# Installs, runs, updates and uninstalls a built installer in a throwaway folder.
#   powershell -ExecutionPolicy Bypass -File packaging\windows\test.ps1
# PATH is cut down to Windows itself, so nothing installed on this computer can help.
# Start menu entries and the uninstall key go to test names and are removed again.
[CmdletBinding()]
param(
    [string]$Files = '',      # the folder build.ps1 wrote, with install.ps1 and payload.zip
    [int]$Port = 3000,        # must match the -TestPort the installer was built with
    [int]$WorkerPort = 8210,
    [string]$Cache = '',      # keeps the 1.5 GB speech model between runs
    [string]$Root = (Join-Path $env:TEMP "insa-url-test-$PID"),
    [string]$Python = '',     # offline testing: an interpreter and uv cache already here
    [string]$UvCache = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not $Files) { $Files = Join-Path (Split-Path -Parent $PSScriptRoot) 'out\windows\files' }
$system = Join-Path $env:SystemRoot 'System32'
$powershell = "$system\WindowsPowerShell\v1.0\powershell.exe"
$env:PATH = "$system;$env:SystemRoot;$system\WindowsPowerShell\v1.0"
$env:INSA_NO_OPEN = '1'
$env:INSA_WORKER_PORT = "$WorkerPort"
$offline = [bool]$UvCache
$install = Join-Path $Root 'install here'    # a space, to catch quoting mistakes
$startMenu = Join-Path $Root 'startmenu'
$key = 'insa-url-test'
$base = "http://127.0.0.1:$Port"
$script:server = $null
$script:failed = 0

foreach ($tool in 'node', 'python', 'uv', 'pnpm', 'ffmpeg') {
    $found = Get-Command $tool -ErrorAction SilentlyContinue
    # Windows ships a "python" stub that only opens the Store.
    if ($found -and $found.Source -notmatch 'WindowsApps') { throw "$tool is still on PATH" }
}

function Check($what, $condition) {
    if ($condition) { Write-Host "  ok    $what" } else { Write-Host "  FAIL  $what"; $script:failed++ }
}

function Install([hashtable]$with = @{}) {
    $options = @{ InstallDir = $install; StartMenu = $startMenu; RegistryName = $key; Nvidia = 'no' }
    if ($Python) { $options.Python = $Python }
    if ($UvCache) { $options.UvCache = $UvCache }
    foreach ($name in $with.Keys) { $options[$name] = $with[$name] }
    if ($offline -or $with.Offline) { $env:UV_OFFLINE = '1' } else { Remove-Item Env:UV_OFFLINE -ErrorAction SilentlyContinue }
    $options.Remove('Offline')
    $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $Files 'install.ps1'), '-Quiet')
    foreach ($name in $options.Keys) { $arguments += @("-$name", $options[$name]) }
    & $powershell @arguments | Out-Host
    $LASTEXITCODE
}

function Uninstall([string[]]$extra = @()) {
    & $powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $install 'uninstall.ps1') `
        -Quiet -RegistryName $key -StartMenu $startMenu @extra | Out-Host
}

function Get-Json($path) { Invoke-RestMethod -Uri "$base$path" -TimeoutSec 30 }

function Start-App {
    $log = Join-Path $Root 'app.log'
    $command = "`"`"$install\launch.cmd`" > `"$log`" 2>&1`""
    $script:server = Start-Process -FilePath "$system\cmd.exe" -ArgumentList '/c', $command -PassThru -WindowStyle Hidden
    foreach ($attempt in 1..240) {
        try { if ((Get-Json '/api/health').ok) { return $true } } catch { Start-Sleep -Milliseconds 500 }
        if ($script:server.HasExited) { break }
    }
    Get-Content -LiteralPath $log -ErrorAction SilentlyContinue | Out-Host
    return $false
}

function Stop-App {
    if ($script:server -and -not $script:server.HasExited) {
        & "$system\taskkill.exe" /PID $script:server.Id /T /F | Out-Null
    }
    $script:server = $null
    foreach ($attempt in 1..40) {
        try { $null = Get-Json '/api/health'; Start-Sleep -Milliseconds 250 } catch { return }
    }
}

# Refuse to start if something already answers: the checks would be about that instead.
try { $null = Get-Json '/api/health'; throw "Something already runs on port $Port" } catch [Net.WebException] { }

try {
    New-Item -ItemType Directory -Force -Path $Root | Out-Null
    $outside = Join-Path $Root 'outside'
    New-Item -ItemType Directory -Force -Path $outside | Out-Null
    Set-Content -LiteralPath (Join-Path $outside 'keep.txt') -Value 'keep'

    Write-Host '== a download that fails leaves nothing that looks installed'
    $code = Install @{ Offline = $true; UvCache = (Join-Path $Root 'empty-cache') }
    Check 'setup reports failure' ($code -ne 0)
    Check 'no finished app' (-not (Test-Path -LiteralPath "$install\app\venv.txt"))
    Check 'no Start menu entry' (-not (Test-Path -LiteralPath "$startMenu\insa-url.lnk"))

    Write-Host '== first install, over the failed one'
    Check 'setup succeeds' ((Install) -eq 0)
    Check 'Start menu entries' ((Test-Path -LiteralPath "$startMenu\insa-url.lnk") -and (Test-Path -LiteralPath "$startMenu\Uninstall insa-url.lnk"))
    Check 'uninstall key' (Test-Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$key")
    if ($Cache -and (Test-Path -LiteralPath "$Cache\models")) {
        Copy-Item -LiteralPath "$Cache\models" -Destination "$install\models" -Recurse
    }

    Write-Host '== start and transcribe a spoken clip on the processor'
    Check 'app starts' (Start-App)
    Check 'page is served' ((Invoke-WebRequest -Uri "$base/" -UseBasicParsing).StatusCode -eq 200)
    Add-Type -AssemblyName System.Speech
    $clip = Join-Path $Root 'clip.wav'
    $voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
    $voice.SetOutputToWaveFile($clip)
    $voice.Speak('Paste a link and the words appear on your screen.')
    $voice.Dispose()
    $reply = & "$system\curl.exe" -sS -H 'X-Insa: 1' -F "files=@$clip" "$base/api/jobs/upload" | ConvertFrom-Json
    $id = $reply.created[0].id
    Check 'upload accepted' ([bool]$id)
    $job = $null
    foreach ($attempt in 1..1800) {
        $job = Get-Json "/api/jobs/$id"
        if ($job.status -eq 'done' -or $job.status -eq 'error') { break }
        Start-Sleep -Seconds 1
    }
    Check "transcribed ($($job.status), $($job.device)) $($job.error.message)" ($job.status -eq 'done' -and $job.device -eq 'cpu')
    $text = (Get-Json "/api/jobs/$id/transcript").original.text -join ' '
    Check "heard: $text" ($text -match 'words')
    $part = & "$system\curl.exe" -sS -o NUL -w '%{http_code} %{content_type}' -H 'Range: bytes=0-99' "$base/api/jobs/$id/audio"
    Check "audio serves ranges ($part)" ($part -like '206 audio/*')

    Write-Host '== restart'
    Stop-App
    Check 'app starts again' (Start-App)
    Check 'transcript still there' ((Get-Json '/api/jobs').total -eq 1)

    Write-Host '== update over the running app'
    if ($Cache -and -not (Test-Path -LiteralPath "$Cache\models")) {
        New-Item -ItemType Directory -Force -Path $Cache | Out-Null
        Copy-Item -LiteralPath "$install\models" -Destination "$Cache\models" -Recurse
    }
    Set-Content -LiteralPath "$install\app\VERSION" -Value '0.0.0-old'
    Set-Content -LiteralPath "$install\data\devices.json" -Value '{}'
    Check 'update succeeds' ((Install) -eq 0)
    Check 'new version in place' ((Get-Content -LiteralPath "$install\app\VERSION" -TotalCount 1) -ne '0.0.0-old')
    Check 'models kept' (Test-Path -LiteralPath "$install\models\transcribe")
    Check 'starts after update' (Start-App)
    Check 'transcript kept' ((Get-Json '/api/jobs').total -eq 1)
    Stop-App

    Write-Host '== an update that fails leaves the old version working'
    $code = Install @{ Offline = $true; Nvidia = 'yes'; UvCache = (Join-Path $Root 'empty-cache-2') }
    Check 'update reports failure' ($code -ne 0)
    Check 'old version still starts' (Start-App)
    Check 'transcript untouched' ((Get-Json '/api/jobs').total -eq 1)
    Stop-App

    Write-Host '== uninstall, keeping transcripts'
    & "$system\cmd.exe" /c mklink /J "$install\data\media\linked" "$outside" | Out-Null
    Uninstall
    Check 'program removed' (-not (Test-Path -LiteralPath "$install\app") -and -not (Test-Path -LiteralPath "$install\runtime"))
    Check 'models removed' (-not (Test-Path -LiteralPath "$install\models"))
    Check 'database kept' (Test-Path -LiteralPath "$install\data\insa.db")
    Check 'paired phones forgotten' (-not (Test-Path -LiteralPath "$install\data\devices.json"))
    Check 'Start menu cleared' (-not (Test-Path -LiteralPath "$startMenu\insa-url.lnk"))
    Check 'uninstall key cleared' (-not (Test-Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$key"))

    Write-Host '== reinstall, then uninstall everything'
    Check 'setup accepts the folder' ((Install) -eq 0)
    Uninstall @('-RemoveData')
    Check 'install folder gone' (-not (Test-Path -LiteralPath $install))
    Check 'nothing outside was deleted' (Test-Path -LiteralPath "$outside\keep.txt")
} finally {
    Stop-App
    Remove-Item -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$key" -ErrorAction SilentlyContinue
}
Write-Host ''
if ($script:failed) { Write-Host "$($script:failed) check(s) failed. Files left in $Root"; exit 1 }
& "$system\cmd.exe" /c rd /s /q "$Root"
Write-Host 'All checks passed.'
