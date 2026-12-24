# Installs, runs, updates and uninstalls a built installer in a throwaway folder.
# The app's own update is tried too, with releases served from this computer.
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
# TEMP can be a short name like RUNNER~1. Processes report the full one, and Stop-App
# compares the two; a folder that exists is needed to look the full name up.
New-Item -ItemType Directory -Force -Path $Root | Out-Null
$Root = [IO.Path]::GetFullPath($Root)
$install = Join-Path $Root 'install here'    # a space, to catch quoting mistakes
$startMenu = Join-Path $Root 'startmenu'
$key = 'insa-url-test'
$base = "http://127.0.0.1:$Port"
$script:server = $null
$script:releases = $null
$script:starts = 0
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
    $script:starts++
    $log = Join-Path $Root "app-$($script:starts).log"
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
    # An app that reopened itself after an update is not under that process.
    Get-CimInstance Win32_Process | Where-Object {
        "$($_.ExecutablePath)".StartsWith("$install\", [StringComparison]::OrdinalIgnoreCase)
    } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    foreach ($attempt in 1..40) {
        try { $null = Get-Json '/api/health'; Start-Sleep -Milliseconds 250 } catch { return }
    }
    Check 'the app stops' $false    # whatever comes next would be about this one
}

# Text without a byte order mark, which JSON and checksum readers would choke on.
function Write-Text($path, $text) { [IO.File]::WriteAllText($path, $text) }

# A release as GitHub describes one, with this setup file in it.
function Publish($setupFile) {
    $name = 'insa-url-windows.exe'
    $folder = Join-Path $site "download\v$version"
    Copy-Item -LiteralPath $setupFile -Destination (Join-Path $folder $name) -Force
    $hash = (Get-FileHash -LiteralPath (Join-Path $folder $name) -Algorithm SHA256).Hash.ToLower()
    Write-Text (Join-Path $folder "$name.sha256") "$hash  $name`n"
    $assets = foreach ($file in $name, "$name.sha256") {
        @{ name = $file; size = (Get-Item -LiteralPath (Join-Path $folder $file)).Length
            browser_download_url = "$source/download/v$version/$file" }
    }
    Write-Text (Join-Path $site 'releases\latest') (@{ tag_name = "v$version"; assets = @($assets) } | ConvertTo-Json -Depth 4)
}

function Send($path) { Invoke-RestMethod -Uri "$base$path" -Method Post -Headers @{ 'X-Insa' = '1' } -TimeoutSec 30 }

function Get-Update {
    $null = Send '/api/update/check'
    foreach ($attempt in 1..600) {
        $update = Get-Json '/api/update'
        if ($update.state -ne 'checking' -and $update.state -ne 'downloading') { return $update }
        Start-Sleep -Milliseconds 500
    }
    $update
}

# Asks for the install, then waits for the app to close and another one to answer.
function Update-App {
    $old = $script:server
    $reply = Send '/api/update/install'
    Check "install accepted ($($reply.state))" ($reply.state -eq 'installing')
    Check 'the old app closes by itself' ($old.WaitForExit(60000))
    $script:server = $null
    foreach ($attempt in 1..600) {
        try { if ((Get-Json '/api/health').ok) { return $true } } catch { Start-Sleep -Milliseconds 500 }
    }
    Get-Content -LiteralPath "$install\setup.log" -Tail 20 -ErrorAction SilentlyContinue | Out-Host
    $false
}

# Refuse to start if something already answers: the checks would be about that instead.
try { $null = Get-Json '/api/health'; throw "Something already runs on port $Port" } catch [Net.WebException] { }

try {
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

    Write-Host '== the app updates itself'
    $version = Get-Content -LiteralPath "$install\app\VERSION" -TotalCount 1
    $setupFile = Join-Path (Split-Path -Parent $Files) 'insa-url-windows.exe'
    $site = Join-Path $Root 'site'
    New-Item -ItemType Directory -Force -Path (Join-Path $site 'releases'), (Join-Path $site "download\v$version") | Out-Null
    $sourcePort = $Port + 700
    $source = "http://127.0.0.1:$sourcePort"
    $serverScript = Join-Path $Root 'releases.js'
    Write-Text $serverScript @'
const { createServer } = require("node:http");
const { createReadStream, statSync } = require("node:fs");
const { join } = require("node:path");
createServer((request, response) => {
  const file = join(__dirname, "site", request.url);
  try {
    response.writeHead(200, { "content-length": statSync(file).size });
    createReadStream(file).pipe(response);
  } catch {
    response.writeHead(404).end();
  }
}).listen(Number(process.argv[2]), "127.0.0.1");
'@
    # A copy of node outside the install folder, which setup would otherwise stop.
    $node = Join-Path $Root 'releases-node.exe'
    Copy-Item -LiteralPath "$install\app\bin\node.exe" -Destination $node
    $script:releases = Start-Process -FilePath $node -ArgumentList "`"$serverScript`"", $sourcePort -PassThru -WindowStyle Hidden
    $env:INSA_UPDATE_SOURCE = $source

    # A setup file that downloads and checks out fine, and then fails.
    $broken = Join-Path $Root 'broken'
    New-Item -ItemType Directory -Force -Path $broken | Out-Null
    Copy-Item -LiteralPath (Join-Path $Files 'install.ps1'), (Join-Path $Files 'ui.ps1') -Destination $broken
    Write-Text (Join-Path $broken 'payload.zip') 'not a zip'
    $brokenExe = Join-Path $broken 'setup.exe'
    $compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    $options = @('/nologo', '/target:winexe', '/platform:x64', "/out:$brokenExe", '/reference:System.Windows.Forms.dll',
        "/win32manifest:$(Join-Path $PSScriptRoot 'setup.manifest')")
    foreach ($name in 'install.ps1', 'ui.ps1', 'payload.zip') { $options += "/resource:$(Join-Path $broken $name),$name" }
    & $compiler @options (Join-Path $PSScriptRoot 'setup.cs') | Out-Host

    Set-Content -LiteralPath "$install\app\VERSION" -Value '0.0.1'
    $realKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\insa-url'
    $real = (Get-ItemProperty -Path $realKey -ErrorAction SilentlyContinue) | Out-String

    Publish $brokenExe
    Check 'starts as an older version' (Start-App)
    $update = Get-Update
    Check "update found and downloaded ($($update.state), $($update.latest)) $($update.error.message)" ($update.state -eq 'ready' -and $update.latest -eq $version)
    Check 'the old version opens again after a failed update' (Update-App)
    $update = Get-Json '/api/update'
    Check "still the old version ($($update.version))" ($update.version -eq '0.0.1')
    Check "the reason is told: $($update.error.message)" ($update.error.code -eq 'update_failed' -and $update.error.message -match 'damaged')
    Check 'transcript untouched' ((Get-Json '/api/jobs').total -eq 1)
    Stop-App

    Publish $setupFile
    Check 'starts again' (Start-App)
    $update = Get-Update
    Check "the good update is ready ($($update.state)) $($update.error.message)" ($update.state -eq 'ready' -and -not $update.error)
    Check 'the new version opens by itself' (Update-App)
    $update = Get-Json '/api/update'
    Check "now $($update.version), no error" ($update.version -eq $version -and -not $update.error)
    Check 'transcript kept' ((Get-Json '/api/jobs').total -eq 1)
    Check 'models kept' (Test-Path -LiteralPath "$install\models\transcribe")
    Check 'uninstall key follows' ((Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$key").DisplayVersion -eq $version)
    Check 'no other install was touched' (((Get-ItemProperty -Path $realKey -ErrorAction SilentlyContinue) | Out-String) -eq $real)
    Stop-App
    Remove-Item Env:INSA_UPDATE_SOURCE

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
    if ($script:releases -and -not $script:releases.HasExited) { Stop-Process -Id $script:releases.Id -Force }
    Remove-Item -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$key" -ErrorAction SilentlyContinue
}
Write-Host ''
if ($script:failed) { Write-Host "$($script:failed) check(s) failed. Files left in $Root"; exit 1 }
& "$system\cmd.exe" /c rd /s /q "$Root"
Write-Host 'All checks passed.'
