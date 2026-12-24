# Removes insa-url from the folder this script is in. Asks before deleting transcripts.
[CmdletBinding()]
param(
    [string]$InstallDir = '',   # the folder this script is in
    [switch]$Quiet,        # no questions; transcripts are kept unless -RemoveData is given
    [switch]$RemoveData,
    [string]$RegistryName = 'insa-url',
    [string]$StartMenu = [Environment]::GetFolderPath('Programs')
)

$ErrorActionPreference = 'Stop'
# Windows PowerShell does not know $PSScriptRoot yet while it reads the defaults above.
if (-not $InstallDir) { $InstallDir = $PSScriptRoot }
$system = Join-Path $env:SystemRoot 'System32'
. (Join-Path $PSScriptRoot 'ui.ps1')

function Remove-Tree($path) {
    Remove-Folder $path
    if (Test-Path -LiteralPath $path) { Write-Host "  Could not remove $path completely." }
}

# What the app may have told Windows about itself. Only what points into this folder goes.
function Remove-Registrations($prefix) {
    $inside = { param($command) "$command".Trim('"').StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) }
    # Opening at login, and whether Task Manager has switched that off. A copy installed to
    # a Start menu of its own, as a test does, calls itself "(development)".
    $current = 'HKCU:\Software\Microsoft\Windows\CurrentVersion'
    foreach ($name in 'insa-url', 'insa-url (development)', 'com.kagusoftware.insa-url', 'electron.app.insa-url') {
        $command = (Get-ItemProperty -Path "$current\Run" -ErrorAction SilentlyContinue).$name
        if ($command -and (& $inside $command)) {
            Remove-ItemProperty -Path "$current\Run" -Name $name
            Remove-ItemProperty -Path "$current\Explorer\StartupApproved\Run" -Name $name -ErrorAction SilentlyContinue
        }
    }
    # Notifications: Electron records the app's id, its icon and the program a click starts.
    foreach ($id in 'com.kagusoftware.insa-url', 'com.kagusoftware.insa-url.development') {
        # The id belongs to every installed copy, so a test copy must not take the real one's.
        $real = $id -eq 'com.kagusoftware.insa-url' -and $RegistryName -eq 'insa-url'
        $setting = "$current\Notifications\Settings\$id"   # the person's switch for them
        if ($real) { Remove-Item -Path $setting -Recurse -Force -ErrorAction SilentlyContinue }
        $notify = "HKCU:\Software\Classes\AppUserModelId\$id"
        if (-not (Test-Path $notify)) { continue }
        $entry = Get-ItemProperty -Path $notify
        $activator = "$($entry.CustomActivator)"
        $server = if ($activator) { "HKCU:\Software\Classes\CLSID\$activator\LocalServer32" }
        $command = if ($server -and (Test-Path $server)) { (Get-ItemProperty -Path $server).'(default)' }
        $ours = (& $inside $command) -or (& $inside $entry.IconUri)
        if (-not ($ours -or $real)) { continue }
        if ($command -and (& $inside $command)) { Remove-Item -Path "HKCU:\Software\Classes\CLSID\$activator" -Recurse -Force }
        Remove-Item -Path $notify -Recurse -Force
        Remove-Item -Path $setting -Recurse -Force -ErrorAction SilentlyContinue
    }
}

try {
    $InstallDir = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
    $marker = Join-Path $InstallDir '.insa-url-install'
    if (-not (Test-Path -LiteralPath $marker)) {
        throw "$InstallDir is not an insa-url folder. Nothing was removed."
    }
    Set-Location -LiteralPath $env:TEMP   # a folder cannot be removed while we stand in it

    $data = Join-Path $InstallDir 'data'
    if (-not $Quiet) {
        Open-Window 'Uninstall insa-url' (Join-Path $InstallDir 'app')
        $choice = Ask 'Remove insa-url and its speech models from this computer?' 'Uninstall', 'Cancel'
        if ($choice -eq 'Cancel') { Close-Window; exit 0 }
        if (Test-Path -LiteralPath $data) {
            $choice = Ask 'Delete your transcripts and saved audio too? This cannot be undone.' 'Delete them', 'Keep them'
            $RemoveData = $choice -eq 'Delete them'
        }
        Say 'Removing...'
    }

    $prefix = $InstallDir + '\'
    Get-CimInstance Win32_Process | Where-Object {
        $_.ProcessId -ne $PID -and $_.ExecutablePath -and
        $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
    } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 1

    Remove-Registrations $prefix
    # shell\ is the window's own settings, browser profile and log.
    foreach ($name in 'app', 'app.new', 'app.old', 'runtime', 'models', 'updates', 'shell') {
        Remove-Tree (Join-Path $InstallDir $name)
    }
    # Phones that were paired must not stay trusted by a later install.
    $devices = Join-Path $data 'devices.json'
    if (Test-Path -LiteralPath $devices) { Remove-Item -LiteralPath $devices -Force }
    if ($RemoveData) { Remove-Tree $data }

    foreach ($name in 'insa-url.lnk', 'Uninstall insa-url.lnk') {
        $link = Join-Path $StartMenu $name
        if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link -Force }
    }
    $key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$RegistryName"
    if (Test-Path $key) { Remove-Item -Path $key -Force }

    foreach ($name in 'launch.cmd', 'uninstall.ps1', 'ui.ps1', 'install.json', 'setup.log', 'setup.log.out', 'payload.tar') {
        $file = Join-Path $InstallDir $name
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
    }

    if (Test-Path -LiteralPath $data) {
        # The marker stays, so that setup accepts this folder again.
        $result = "insa-url was removed. Your transcripts are still in $data"
    } else {
        Remove-Item -LiteralPath $marker -Force
        if (-not (Get-ChildItem -LiteralPath $InstallDir -Force)) { Remove-Item -LiteralPath $InstallDir -Force }
        $result = 'insa-url was removed.'
    }
    Say $result
    if (-not $Quiet) { $null = Ask $result 'Close' }
    Close-Window
    exit 0
} catch {
    Write-Host "  $($_.Exception.Message)"
    if ($script:form -and -not $script:closed) { $null = Ask $_.Exception.Message 'Close' }
    Close-Window
    exit 1
}
