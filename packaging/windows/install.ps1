# Installs or updates insa-url for the current user. No admin rights.
# The setup .exe unpacks this next to payload.zip and runs it.
#
# The rule that keeps a broken download harmless: everything new is prepared beside the
# old copy, and the new copy is only moved into place once it has been checked.
[CmdletBinding()]
param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'insa-url'),
    [ValidateSet('auto', 'yes', 'no')][string]$Nvidia = 'auto',
    [switch]$Quiet,           # no window, no questions, and do not start the app afterwards
    [string]$RegistryName = 'insa-url',
    [string]$StartMenu = [Environment]::GetFolderPath('Programs'),
    [string]$Python = '',     # testing: use this interpreter instead of downloading one
    [string]$UvCache = ''     # testing: an existing uv download cache
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$system = Join-Path $env:SystemRoot 'System32'
. (Join-Path $PSScriptRoot 'ui.ps1')

function Remove-Tree($path) {
    # rd removes a link or junction itself and never follows it.
    if (Test-Path -LiteralPath $path) { & "$system\cmd.exe" /c rd /s /q "$path" }
    if (Test-Path -LiteralPath $path) { throw "Could not remove $path. Is a file in it still open?" }
}

function Move-Folder($from, $to) {
    # A virus scanner can hold a folder for a moment after it has been written.
    foreach ($attempt in 1..20) {
        try { [IO.Directory]::Move($from, $to); return } catch { Start-Sleep -Milliseconds 500 }
    }
    [IO.Directory]::Move($from, $to)
}

function New-Shortcut($path, $target, $arguments, $icon) {
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
    $shortcut.TargetPath = $target
    $shortcut.Arguments = $arguments
    $shortcut.WorkingDirectory = $env:USERPROFILE
    $shortcut.IconLocation = "$icon,0"
    $shortcut.Save()
}

try {
    $InstallDir = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
    $marker = Join-Path $InstallDir '.insa-url-install'
    if (-not $Quiet) { Open-Window 'insa-url setup' $PSScriptRoot }
    if ((Test-Path -LiteralPath $InstallDir) -and -not (Test-Path -LiteralPath $marker) -and
        (Get-ChildItem -LiteralPath $InstallDir -Force | Select-Object -First 1)) {
        throw "$InstallDir already contains other files. Nothing was changed."
    }
    $updating = Test-Path -LiteralPath (Join-Path $InstallDir 'app\venv.txt')

    $prefix = $InstallDir + '\'
    $running = @(Get-CimInstance Win32_Process | Where-Object {
            $_.ProcessId -ne $PID -and $_.ExecutablePath -and
            $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
        })
    if ($running) {
        if (-not $Quiet -and (Ask 'insa-url is running. Close it and update?' 'Close and update', 'Cancel') -eq 'Cancel') {
            Close-Window
            exit 1
        }
        foreach ($process in $running) {
            Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
        }
        Start-Sleep -Seconds 1
    }

    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    Set-Content -LiteralPath $marker -Value 'insa-url' -Encoding Ascii
    $free = (New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($InstallDir))).AvailableFreeSpace
    if ($free -lt 7GB) {
        throw ('Only {0:N1} GB is free. insa-url and its speech models need 7 GB.' -f ($free / 1GB))
    }

    Say $(if ($updating) { 'Updating insa-url. Your transcripts stay.' } else { 'Unpacking insa-url...' })
    $new = Join-Path $InstallDir 'app.new'
    $app = Join-Path $InstallDir 'app'
    $old = Join-Path $InstallDir 'app.old'
    Remove-Tree $new
    Remove-Tree $old
    New-Item -ItemType Directory -Path $new | Out-Null
    $log = Join-Path $InstallDir 'setup.log'
    if (Invoke-Tool "$system\tar.exe" @('-xf', (Join-Path $PSScriptRoot 'payload.zip'), '-C', $new) $log) {
        throw 'The setup file is damaged. Download it again.'
    }

    if ($Nvidia -eq 'auto') {
        $cards = @(Get-CimInstance Win32_VideoController | Where-Object { $_.Name -match 'NVIDIA' })
        $Nvidia = if ($cards) { 'yes' } else { 'no' }
    }
    $pythonVersion = (Get-Content -Raw (Join-Path $new 'versions.json') | ConvertFrom-Json).python

    # One environment per set of packages, so an update never touches the one in use.
    $lock = (Get-FileHash -LiteralPath (Join-Path $new 'worker\uv.lock') -Algorithm SHA256).Hash
    $venvName = 'venv-{0}-{1}-{2}' -f $lock.Substring(0, 10).ToLower(), $pythonVersion, $Nvidia
    $runtime = Join-Path $InstallDir 'runtime'
    $venv = Join-Path $runtime $venvName
    $complete = Join-Path $venv '.complete'

    if (-not (Test-Path -LiteralPath $complete)) {
        Remove-Tree $venv
        $size = if ($Nvidia -eq 'yes') { 'about 900 MB with the NVIDIA libraries' } else { 'about 250 MB' }
        Say "Downloading Python and its packages, $size. This happens once."
        Remove-Item Env:PYTHONPATH, Env:PYTHONHOME, Env:VIRTUAL_ENV -ErrorAction SilentlyContinue
        $env:UV_PROJECT_ENVIRONMENT = $venv
        $env:UV_PYTHON_INSTALL_DIR = Join-Path $runtime 'python'
        $env:UV_CACHE_DIR = if ($UvCache) { $UvCache } else { Join-Path $runtime 'cache' }
        $env:UV_HTTP_TIMEOUT = '120'
        $env:UV_NO_CONFIG = '1'
        # uv checks every download against the hashes recorded in uv.lock.
        $arguments = @('sync', '--frozen', '--no-default-groups', '--project', (Join-Path $new 'worker'))
        if ($Nvidia -eq 'yes') { $arguments += @('--group', 'nvidia') }
        $arguments += if ($Python) { @('--python', $Python) } else { @('--managed-python', '--python', $pythonVersion) }
        foreach ($attempt in 1..3) {
            if (-not (Invoke-Tool (Join-Path $new 'bin\uv.exe') $arguments $log)) { break }
            if ($attempt -eq 3) {
                throw 'The download failed. Check your internet connection and run setup again. What arrived is kept.'
            }
            Say "The download was interrupted. Trying again ($attempt of 2)..."
            Start-Sleep -Seconds (5 * $attempt)
        }
    }

    Say 'Checking...'
    $env:PYTHONPATH = Join-Path $new 'worker'
    $env:PYTHONDONTWRITEBYTECODE = '1'
    $check = @('-c', 'import app.main, app.slides, faster_whisper, ctranslate2, av, rapidocr, yt_dlp')
    if (Invoke-Tool (Join-Path $venv 'Scripts\python.exe') $check $log) {
        throw 'The installed files did not pass the check. Run setup again.'
    }
    Remove-Item Env:PYTHONPATH, Env:PYTHONDONTWRITEBYTECODE
    Set-Content -LiteralPath $complete -Value 'ok' -Encoding Ascii
    Set-Content -LiteralPath (Join-Path $new 'venv.txt') -Value $venvName -Encoding Ascii

    # The switch. Until here the old copy, if any, is untouched.
    if (Test-Path -LiteralPath $app) { Move-Folder $app $old }
    try { Move-Folder $new $app } catch {
        if (Test-Path -LiteralPath $old) { Move-Folder $old $app }
        throw
    }
    foreach ($name in 'launch.cmd', 'uninstall.ps1', 'ui.ps1') {
        Copy-Item -LiteralPath (Join-Path $app $name) -Destination $InstallDir -Force
    }

    Remove-Tree $old
    Get-ChildItem -LiteralPath $runtime -Directory -Filter 'venv-*' |
        Where-Object { $_.Name -ne $venvName } | ForEach-Object { Remove-Tree $_.FullName }
    if (-not $UvCache) { Remove-Tree (Join-Path $runtime 'cache') }
    Remove-Item -LiteralPath $log, "$log.out" -ErrorAction SilentlyContinue

    $launch = Join-Path $InstallDir 'launch.cmd'
    $uninstall = Join-Path $InstallDir 'uninstall.ps1'
    $icon = Join-Path $app 'insa-url.ico'
    $powershell = "$system\WindowsPowerShell\v1.0\powershell.exe"
    $uninstallArguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$uninstall`" -RegistryName `"$RegistryName`" -StartMenu `"$StartMenu`""
    New-Item -ItemType Directory -Force -Path $StartMenu | Out-Null
    New-Shortcut (Join-Path $StartMenu 'insa-url.lnk') $launch '' $icon
    New-Shortcut (Join-Path $StartMenu 'Uninstall insa-url.lnk') $powershell $uninstallArguments $icon

    $key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$RegistryName"
    New-Item -Path $key -Force | Out-Null
    $values = @{
        DisplayName     = 'insa-url'
        DisplayVersion  = (Get-Content -LiteralPath (Join-Path $app 'VERSION') -TotalCount 1)
        DisplayIcon     = $icon
        Publisher       = 'insa-url'
        InstallLocation = $InstallDir
        UninstallString = "`"$powershell`" $uninstallArguments"
    }
    foreach ($name in $values.Keys) { Set-ItemProperty -Path $key -Name $name -Value $values[$name] }
    Set-ItemProperty -Path $key -Name NoModify -Value 1 -Type DWord
    Set-ItemProperty -Path $key -Name NoRepair -Value 1 -Type DWord

    Say 'Installed. insa-url is in the Start menu. The speech model (1.5 GB) downloads with your first transcript.'
    if (-not $Quiet -and (Ask $script:status.Text 'Open insa-url', 'Close') -eq 'Open insa-url') {
        Start-Process -FilePath (Join-Path $StartMenu 'insa-url.lnk')
    }
    Close-Window
    exit 0
} catch {
    $message = "Setup did not finish. $($_.Exception.Message)"
    Write-Host "  $message"
    if ($script:form -and -not $script:closed) {
        $null = Ask "$message A version installed earlier still works." 'Close'
    }
    Close-Window
    exit 1
}
