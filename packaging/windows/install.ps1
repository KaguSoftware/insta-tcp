# Installs or updates insa-url for the current user. No admin rights.
# The setup .exe unpacks this next to payload.lzms and runs it. With -Update it was started
# by the installed app: it asks nothing and opens the app again, whether it worked or not.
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
    [string]$UvCache = '',    # testing: an existing uv download cache
    [switch]$Update,
    [string]$WaitFor = ''     # with -Update: ids of the old app's processes, comma separated
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$system = Join-Path $env:SystemRoot 'System32'
. (Join-Path $PSScriptRoot 'ui.ps1')

$script:steps = if ($Update) { 5 } else { 4 }
$script:step = 0
function Next-Step($text) {
    $script:step++
    Say $text "Step $($script:step) of $($script:steps)"
}

function Remove-Tree($path) {
    Remove-Folder $path
    if (Test-Path -LiteralPath $path) { throw "Could not remove $path. Is a file in it still open?" }
}

function Move-Folder($from, $to) {
    # A virus scanner can hold a folder for a moment after it has been written.
    foreach ($attempt in 1..40) {
        try { [IO.Directory]::Move($from, $to); return } catch { Step-Block; Start-Sleep -Milliseconds 250 }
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

function Start-App {
    # A test on a computer in use: launch.cmd's console would open on the main screen.
    $style = if ($env:INSA_TEST_BOUNDS) { 'Hidden' } else { 'Normal' }
    # Nothing of the run that started setup may reach the app: with ELECTRON_RUN_AS_NODE
    # it would not even open a window.
    Get-ChildItem Env: | Where-Object { $_.Name -match '^(ELECTRON|INSA)_' } |
        ForEach-Object { Remove-Item -LiteralPath "Env:$($_.Name)" }
    $exe = Join-Path $InstallDir 'app\insa-url.exe'
    if (-not (Test-Path -LiteralPath $exe)) {
        # A failed update from 0.1.2 or earlier: its page is already open in the browser.
        $env:INSA_NO_BROWSER = '1'
        $exe = Join-Path $InstallDir 'launch.cmd'
    }
    if ($exe -like '*.cmd') { Start-Process -FilePath $exe -WorkingDirectory $env:USERPROFILE -WindowStyle $style }
    else { Start-Process -FilePath $exe -WorkingDirectory $env:USERPROFILE }
}

function Wait-ForExit($ids, [int]$seconds) {
    $until = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $until -and (Get-Process -Id $ids -ErrorAction SilentlyContinue)) {
        Step-Block
        Start-Sleep -Milliseconds 100
    }
}

# Whatever runs from the install folder.
function Get-Installed($prefix) {
    Get-CimInstance Win32_Process | Where-Object {
        $_.ProcessId -ne $PID -and $_.ExecutablePath -and
        $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
    }
}

# The window is asked to close first; with "keep in the tray" on that only hides it, so
# what is left after a moment is stopped.
function Stop-Installed($prefix, $running) {
    $windows = @(Get-Process -Id @($running | ForEach-Object { $_.ProcessId }) -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -eq 'insa-url' -and $_.MainWindowHandle -ne [IntPtr]::Zero })
    if ($windows) {
        foreach ($window in $windows) { $null = $window.CloseMainWindow() }
        Wait-ForExit @($windows | ForEach-Object { $_.Id }) 5
    }
    foreach ($process in @(Get-Installed $prefix)) {
        Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Seconds 1
}

function Assert-Space($needed) {
    $free = (New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($InstallDir))).AvailableFreeSpace
    if ($free -lt $needed) {
        throw ('Only {0:N1} GB is free on this drive. insa-url needs {1:N1} GB to set this up.' -f ($free / 1GB), ($needed / 1GB))
    }
}

# The same packages give the same name, whatever the app's own version is, so an update
# that changes none of them downloads nothing. setup.mjs does the same on a Mac.
function Get-LockKey($path) {
    $text = [IO.File]::ReadAllText($path).Replace("`r", '')
    $text = [regex]::Replace($text, '(?m)(^name = "insa-url-worker"\n)version = "[^"]*"\n', '$1')
    $sha = [Security.Cryptography.SHA256]::Create()
    $hash = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text))
    $sha.Dispose()
    [BitConverter]::ToString($hash, 0, 5).Replace('-', '').ToLower()
}

try {
    $InstallDir = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
    $marker = Join-Path $InstallDir '.insa-url-install'
    if (-not $Quiet) { Open-Window 'insa-url setup' $PSScriptRoot }
    # How this copy was installed, so that an update puts the same things in the same places.
    $record = Join-Path $InstallDir 'install.json'
    if ($Update) {
        Next-Step 'Waiting for insa-url to close...'
        $ids = @($WaitFor -split ',' | Where-Object { $_ } | ForEach-Object { [int]$_ })
        if ($ids) { Wait-ForExit $ids 60 }
        if (Test-Path -LiteralPath $record) {
            $was = Get-Content -Raw -Encoding UTF8 -LiteralPath $record | ConvertFrom-Json
            $RegistryName = $was.registryName
            $StartMenu = $was.startMenu
            $Nvidia = $was.nvidia
        } elseif ($InstallDir -ne (Join-Path $env:LOCALAPPDATA 'insa-url')) {
            throw 'install.json is missing from the install folder.'
        }
    }
    $choice = $Nvidia
    if ((Test-Path -LiteralPath $InstallDir) -and -not (Test-Path -LiteralPath $marker) -and
        (Get-ChildItem -LiteralPath $InstallDir -Force | Select-Object -First 1)) {
        throw "$InstallDir already contains other files. Nothing was changed."
    }
    $new = Join-Path $InstallDir 'app.new'
    $app = Join-Path $InstallDir 'app'
    $old = Join-Path $InstallDir 'app.old'
    # A setup that was cut off between the two moves below: the old copy is the only one.
    if (-not (Test-Path -LiteralPath $app) -and (Test-Path -LiteralPath $old)) { Move-Folder $old $app }
    $updating = Test-Path -LiteralPath (Join-Path $app 'venv.txt')

    $prefix = $InstallDir + '\'
    $running = @(Get-Installed $prefix)
    if ($running) {
        if (-not $Quiet -and -not $Update -and (Ask 'insa-url is running. Close it and update?' 'Close and update', 'Cancel') -eq 'Cancel') {
            Close-Window
            exit 1
        }
        Stop-Installed $prefix $running
    }

    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    Set-Content -LiteralPath $marker -Value 'insa-url' -Encoding Ascii
    Assert-Space 1.2GB   # the new copy beside the old one, and the archive it comes from

    Next-Step $(if ($updating) { 'Updating insa-url. Your transcripts stay.' } else { 'Unpacking insa-url...' })
    Remove-Tree $new
    Remove-Tree $old
    New-Item -ItemType Directory -Path $new | Out-Null
    $log = Join-Path $InstallDir 'setup.log'
    $archive = Join-Path $InstallDir 'payload.tar'
    try {
        Add-Type -Path (Join-Path $PSScriptRoot 'pack.cs')
        $pack = New-Object InsaPack((Join-Path $PSScriptRoot 'payload.lzms'), $archive)
        try { while ($pack.Next()) { Step-Block } } finally { $pack.Dispose() }
        if (Invoke-Tool "$system\tar.exe" @('-xf', $archive, '-C', $new) $log) { throw 'tar failed' }
    } catch {
        Write-Host "  $($_.Exception.Message)"
        if ($script:closed) { throw }
        throw 'The setup file is damaged. Download it again.'
    }
    Remove-Item -LiteralPath $archive -Force

    if ($Nvidia -eq 'auto') {
        $cards = @(Get-CimInstance Win32_VideoController | Where-Object { $_.Name -match 'NVIDIA' })
        $Nvidia = if ($cards) { 'yes' } else { 'no' }
    }
    $pythonVersion = (Get-Content -Raw (Join-Path $new 'versions.json') | ConvertFrom-Json).python

    # One environment per set of packages, so an update never touches the one in use.
    $venvName = 'venv-{0}-{1}-{2}' -f (Get-LockKey (Join-Path $new 'worker\uv.lock')), $pythonVersion, $Nvidia
    $runtime = Join-Path $InstallDir 'runtime'
    $uv = Join-Path $new 'bin\uv.exe'
    Remove-Item Env:PYTHONPATH, Env:PYTHONHOME, Env:VIRTUAL_ENV -ErrorAction SilentlyContinue
    $env:UV_PYTHON_INSTALL_DIR = Join-Path $runtime 'python'
    $env:UV_CACHE_DIR = if ($UvCache) { $UvCache } else { Join-Path $runtime 'cache' }
    $env:UV_HTTP_TIMEOUT = '120'
    $env:UV_NO_CONFIG = '1'
    $sync = @('sync', '--frozen', '--no-default-groups', '--project', (Join-Path $new 'worker'))
    if ($Nvidia -eq 'yes') { $sync += @('--group', 'nvidia') }

    # An environment made before may hold exactly these packages under another name, as
    # the ones of 0.1.2 and earlier do. --check only looks and changes nothing.
    if (-not (Test-Path -LiteralPath (Join-Path $runtime "$venvName\.complete"))) {
        $others = Get-ChildItem -LiteralPath $runtime -Directory -Filter "venv-*-$pythonVersion-$Nvidia" -ErrorAction SilentlyContinue |
            Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName '.complete') }
        foreach ($other in $others) {
            Say 'Looking at what is already here...' "Step $($script:step + 1) of $($script:steps)"
            $env:UV_PROJECT_ENVIRONMENT = $other.FullName
            if (-not (Invoke-Tool $uv ($sync + @('--check', '--offline')) $log)) { $venvName = $other.Name; break }
        }
    }
    $venv = Join-Path $runtime $venvName
    $complete = Join-Path $venv '.complete'
    $make = -not (Test-Path -LiteralPath $complete)

    # What is still to come: the environment and the two speech models, unless they are here.
    $needed = 0.3GB
    if ($make) { $needed += if ($Nvidia -eq 'yes') { 2.3GB } else { 1GB } }
    foreach ($model in @(@('transcribe', 1.7GB), @('translate', 1.6GB))) {
        if (-not (Test-Path -LiteralPath (Join-Path $InstallDir "models\$($model[0])\model.bin"))) { $needed += $model[1] }
    }
    Assert-Space $needed

    if ($make) {
        Remove-Tree $venv
        $size = if ($Nvidia -eq 'yes') { 'about 900 MB with the NVIDIA libraries' } else { 'about 250 MB' }
        Next-Step "Downloading Python and its packages, $size. This happens once."
        $env:UV_PROJECT_ENVIRONMENT = $venv
        # uv checks every download against the hashes recorded in uv.lock. Compiling now
        # makes the first start quick.
        $arguments = $sync + @('--compile-bytecode')
        $arguments += if ($Python) { @('--python', $Python) } else { @('--managed-python', '--python', $pythonVersion) }
        # uv says little while a large package arrives, so show that the disk is filling.
        $drive = New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($InstallDir))
        $script:before = $drive.AvailableFreeSpace
        $script:clock = [Diagnostics.Stopwatch]::StartNew()
        $moving = {
            param($line)
            $written = [Math]::Max(0, ($script:before - $drive.AvailableFreeSpace) / 1MB)
            '{0:N0} MB written so far, {1}:{2:00}. {3}' -f $written,
                [int][Math]::Floor($script:clock.Elapsed.TotalMinutes), $script:clock.Elapsed.Seconds, $line
        }
        foreach ($attempt in 1..3) {
            if (-not (Invoke-Tool $uv $arguments $log $moving)) { break }
            if ($attempt -eq 3) {
                throw 'The download failed. Check your internet connection and run setup again. What arrived is kept.'
            }
            Say "The download was interrupted. Trying again ($attempt of 2)..." "Step $($script:step) of $($script:steps)"
            Start-Sleep -Seconds (5 * $attempt)
        }
    } else {
        Next-Step 'Python and its packages are already here.'
    }

    # Before the switch: the worker's packages load, and the new program runs.
    Next-Step 'Checking...'
    $interpreter = Join-Path $venv 'Scripts\python.exe'
    $env:PYTHONPATH = Join-Path $new 'worker'
    $env:PYTHONDONTWRITEBYTECODE = '1'
    $check = @('-c', 'import app.main, app.slides, faster_whisper, ctranslate2, av, rapidocr, yt_dlp')
    if (Invoke-Tool $interpreter $check $log) { throw 'The installed files did not pass the check. Run setup again.' }
    Remove-Item Env:PYTHONPATH, Env:PYTHONDONTWRITEBYTECODE
    $env:ELECTRON_RUN_AS_NODE = '1'
    $code = Invoke-Tool (Join-Path $new 'insa-url.exe') @('-p', 'process.versions.node') $log
    Remove-Item Env:ELECTRON_RUN_AS_NODE
    if ($code) { throw 'The new version of insa-url does not run on this computer.' }
    # The app's own code, compiled now rather than at the first start. Only for speed.
    $null = Invoke-Tool $interpreter @('-m', 'compileall', '-q', (Join-Path $new 'worker\app')) $log
    Set-Content -LiteralPath $complete -Value 'ok' -Encoding Ascii
    Set-Content -LiteralPath (Join-Path $new 'venv.txt') -Value $venvName -Encoding Ascii

    # The switch. Until here the old copy, if any, is untouched.
    Next-Step 'Finishing...'
    # Something may have been started again meanwhile.
    $running = @(Get-Installed $prefix)
    if ($running) { Stop-Installed $prefix $running }
    if (Test-Path -LiteralPath $app) { Move-Folder $app $old }
    try { Move-Folder $new $app } catch {
        if (Test-Path -LiteralPath $old) { Move-Folder $old $app }
        throw
    }
    foreach ($name in 'launch.cmd', 'uninstall.ps1', 'ui.ps1') {
        Copy-Item -LiteralPath (Join-Path $app $name) -Destination $InstallDir -Force
    }

    $exe = Join-Path $app 'insa-url.exe'
    $uninstall = Join-Path $InstallDir 'uninstall.ps1'
    $powershell = "$system\WindowsPowerShell\v1.0\powershell.exe"
    $uninstallArguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$uninstall`" -RegistryName `"$RegistryName`" -StartMenu `"$StartMenu`""
    New-Item -ItemType Directory -Force -Path $StartMenu | Out-Null
    New-Shortcut (Join-Path $StartMenu 'insa-url.lnk') $exe '' $exe
    New-Shortcut (Join-Path $StartMenu 'Uninstall insa-url.lnk') $powershell $uninstallArguments $exe

    $key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$RegistryName"
    New-Item -Path $key -Force | Out-Null
    $values = @{
        DisplayName     = 'insa-url'
        DisplayVersion  = (Get-Content -LiteralPath (Join-Path $app 'VERSION') -TotalCount 1)
        DisplayIcon     = $exe
        Publisher       = 'insa-url'
        InstallLocation = $InstallDir
        UninstallString = "`"$powershell`" $uninstallArguments"
    }
    foreach ($name in $values.Keys) { Set-ItemProperty -Path $key -Name $name -Value $values[$name] }
    @{ registryName = $RegistryName; startMenu = $StartMenu; nvidia = $choice } | ConvertTo-Json |
        Set-Content -LiteralPath $record -Encoding UTF8
    Set-ItemProperty -Path $key -Name NoModify -Value 1 -Type DWord
    Set-ItemProperty -Path $key -Name NoRepair -Value 1 -Type DWord

    # Tidying up. The new version is in place, so nothing here is a reason to fail.
    $stale = @($old)
    $stale += Get-ChildItem -LiteralPath $runtime -Directory -Filter 'venv-*' |
        Where-Object { $_.Name -ne $venvName } | ForEach-Object { $_.FullName }
    if (-not $UvCache) { $stale += Join-Path $runtime 'cache' }
    foreach ($folder in $stale) { Remove-Folder $folder }
    Remove-Item -LiteralPath $log, "$log.out" -ErrorAction SilentlyContinue

    Say 'Installed. insa-url is in the Start menu. The speech model (1.5 GB) downloads with your first transcript.'
    if ($Update) {
        Close-Window
        Start-App
        exit 0
    }
    if (-not $Quiet -and (Ask $script:status.Text 'Open insa-url', 'Close') -eq 'Open insa-url') { Start-App }
    Close-Window
    exit 0
} catch {
    $reason = $_.Exception.Message
    $message = "Setup did not finish. $reason"
    Write-Host "  $message"
    # What was being prepared is of no use now; what was downloaded stays for next time.
    if ($InstallDir -and (Test-Path -LiteralPath (Join-Path $InstallDir '.insa-url-install'))) {
        try {
            Remove-Folder (Join-Path $InstallDir 'app.new')
            Remove-Item -LiteralPath (Join-Path $InstallDir 'payload.tar') -Force -ErrorAction SilentlyContinue
        } catch { }
    }
    if ($Update) {
        Close-Window
        # The app reads this when it opens again and says why it is still the old version.
        $data = Join-Path $InstallDir 'data'
        New-Item -ItemType Directory -Force -Path $data | Out-Null
        Set-Content -LiteralPath (Join-Path $data 'update-result.txt') -Value $reason -Encoding UTF8
        if (Test-Path -LiteralPath (Join-Path $InstallDir 'app\venv.txt')) { Start-App }
        exit 1
    }
    if ($script:form -and -not $script:closed) {
        $null = Ask "$message A version installed earlier still works." 'Close'
    }
    Close-Window
    exit 1
}
