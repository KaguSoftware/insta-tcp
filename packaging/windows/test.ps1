# Installs, runs, updates and uninstalls a built installer in a throwaway folder.
# The app's own update is tried too, with releases served from this computer, and so is
# the update from 0.1.2, the last version that ran in a browser, and from 0.3.0.
#   powershell -ExecutionPolicy Bypass -File packaging\windows\test.ps1
# PATH is cut down to Windows itself, so nothing installed on this computer can help. Only
# the test itself uses node, to serve releases and to reach the app's page.
# Start menu entries and the uninstall key go to test names and are removed again.
# On a computer someone is using, set INSA_TEST_BOUNDS="x,y,width,height" to have every
# window open there, such as on a second screen. The update from the published 0.1.2 is then
# left out: its windows cannot be told where to open.
[CmdletBinding()]
param(
    [string]$Files = '',      # the folder build.ps1 wrote, with install.ps1 and payload.lzms
    [string]$Cache = '',      # keeps the 1.5 GB speech model between runs
    [string]$Root = (Join-Path $env:TEMP "insa-url-test-$PID"),
    [string]$Python = '',     # offline testing: an interpreter and uv cache already here
    [string]$UvCache = '',
    [string]$Old = ''         # the setup file of 0.1.2 or earlier; downloaded when not given
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not $Files) { $Files = Join-Path (Split-Path -Parent $PSScriptRoot) 'out\windows\files' }
$system = Join-Path $env:SystemRoot 'System32'
$powershell = "$system\WindowsPowerShell\v1.0\powershell.exe"
$node = (Get-Command node.exe).Source   # 22 or newer, for its WebSocket
$env:PATH = "$system;$env:SystemRoot;$system\WindowsPowerShell\v1.0"
$offline = [bool]$UvCache
# TEMP can be a short name like RUNNER~1. Processes report the full one, and the two are
# compared; a folder that exists is needed to look the full name up.
New-Item -ItemType Directory -Force -Path $Root | Out-Null
$Root = (Get-Item -LiteralPath $Root).FullName
$install = Join-Path $Root 'install here'    # a space, to catch quoting mistakes
$startMenu = Join-Path $Root 'startmenu'
$key = 'insa-url-test'
$uninstallKeys = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$appId = 'com.kagusoftware.insa-url.development'
$notifyKey = "HKCU:\Software\Classes\AppUserModelId\$appId"
# What a copy outside the real Start menu calls itself, at login and to notifications.
$loginName = 'insa-url (development)'
# The entry of a real install on this computer, which nothing here may touch. Electron
# once pointed it at whatever copy showed a notification.
$realLink = Join-Path ([Environment]::GetFolderPath('Programs')) 'insa-url.lnk'
function Get-LinkTarget($path) {
    if (Test-Path -LiteralPath $path) { (New-Object -ComObject WScript.Shell).CreateShortcut($path).TargetPath }
}
$realTarget = Get-LinkTarget $realLink
# Electron writes a shortcut named insa-url for whatever copy shows a notification, whatever
# the copy calls itself. So everything started from here on gets a profile of its own.
$env:USERPROFILE = Join-Path $Root 'profile'
$env:APPDATA = Join-Path $env:USERPROFILE 'AppData\Roaming'
New-Item -ItemType Directory -Force -Path (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs') | Out-Null
$hadNotify = Test-Path $notifyKey
$script:shell = $null      # the app this test started
$script:debug = 0          # its debugging port
$script:releases = $null
$script:failed = 0

foreach ($tool in 'node', 'python', 'uv', 'pnpm', 'ffmpeg') {
    $found = Get-Command $tool -ErrorAction SilentlyContinue
    # Windows ships a "python" stub that only opens the Store.
    if ($found -and $found.Source -notmatch 'WindowsApps') { throw "$tool is still on PATH" }
}

Add-Type -Namespace Insa -Name Windows -MemberDefinition @'
public delegate bool Each(System.IntPtr window, System.IntPtr data);
[DllImport("user32.dll")] public static extern bool EnumWindows(Each each, System.IntPtr data);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr window);
public struct Box { public int Left, Top, Right, Bottom; }
[DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr window, out Box box);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(System.IntPtr window, System.Text.StringBuilder name, int size);
[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(System.IntPtr window, out int process);
[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr window, uint message, System.IntPtr w, System.IntPtr l);
// The app's own window. Windows gives a program small windows of its own as well, and
// Process.MainWindowHandle can be one of those.
public static System.IntPtr Of(int process)
{
    System.IntPtr found = System.IntPtr.Zero;
    EnumWindows(delegate(System.IntPtr window, System.IntPtr data)
    {
        int owner;
        GetWindowThreadProcessId(window, out owner);
        System.Text.StringBuilder name = new System.Text.StringBuilder(200);
        GetClassName(window, name, 200);
        if (owner == process && IsWindowVisible(window) && name.ToString() == "Chrome_WidgetWin_1") found = window;
        return true;
    }, System.IntPtr.Zero);
    return found;
}
// Console windows, the old kind and Windows Terminal's.
public static int Consoles()
{
    int found = 0;
    EnumWindows(delegate(System.IntPtr window, System.IntPtr data)
    {
        System.Text.StringBuilder name = new System.Text.StringBuilder(200);
        GetClassName(window, name, 200);
        string text = name.ToString();
        if (IsWindowVisible(window) && (text == "ConsoleWindowClass" || text == "CASCADIA_HOSTING_WINDOW_CLASS")) found++;
        return true;
    }, System.IntPtr.Zero);
    return found;
}
'@

function Check($what, $condition) {
    if ($condition) { Write-Host "  ok    $what" } else { Write-Host "  FAIL  $what"; $script:failed++ }
}

# Where the app's window opens, for INSA_TEST_BOUNDS. The app restores what its settings
# say, so they say it before every start.
function Set-Bounds($folder = $install) {
    if (-not $env:INSA_TEST_BOUNDS) { return }
    $x, $y, $width, $height = $env:INSA_TEST_BOUNDS -split ',' | ForEach-Object { [int]$_ }
    $file = Join-Path $folder 'shell\settings.json'
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $file) | Out-Null
    $settings = if (Test-Path -LiteralPath $file) { Get-Content -Raw -LiteralPath $file | ConvertFrom-Json } else { New-Object psobject }
    $settings | Add-Member -Force -NotePropertyName bounds -NotePropertyValue @{ x = $x; y = $y; width = $width; height = $height }
    $settings | Add-Member -Force -NotePropertyName toldAboutTray -NotePropertyValue $true   # no notice about the tray
    $settings | Add-Member -Force -NotePropertyName notifications -NotePropertyValue $false
    Write-Text $file ($settings | ConvertTo-Json -Depth 4)
}

# Text without a byte order mark, which JSON and checksum readers would choke on.
function Write-Text($path, $text) { [IO.File]::WriteAllText($path, $text) }

function Get-FreePort {
    $listener = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $port = $listener.LocalEndpoint.Port
    $listener.Stop()
    $port
}

function Test-Port($port) {
    $client = New-Object Net.Sockets.TcpClient
    try { $client.Connect('127.0.0.1', $port); $true } catch { $false } finally { $client.Close() }
}

function Wait-Until([int]$seconds, [scriptblock]$test) {
    $until = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $until) {
        $found = try { & $test } catch { $null }
        if ($found) { return $found }
        Start-Sleep -Milliseconds 500
    }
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
    $code = $LASTEXITCODE
    Remove-Item Env:UV_OFFLINE -ErrorAction SilentlyContinue
    $code
}

function Uninstall($from = $install, $name = $key, $menu = $startMenu, [string[]]$extra = @()) {
    & $powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $from 'uninstall.ps1') `
        -Quiet -RegistryName $name -StartMenu $menu @extra | Out-Host
}

# Whatever runs from a folder of this test.
function Get-Running($folder = $install) {
    @(Get-CimInstance Win32_Process | Where-Object {
            "$($_.ExecutablePath)".StartsWith("$folder\", [StringComparison]::OrdinalIgnoreCase)
        })
}

# The app's own process: the one with the window.
function Get-Window($folder = $install) {
    Get-Process -Name insa-url -ErrorAction SilentlyContinue |
        Where-Object { "$($_.Path)".StartsWith("$folder\", [StringComparison]::OrdinalIgnoreCase) } |
        ForEach-Object { [Insa.Windows]::Of($_.Id) } | Where-Object { $_ -ne [IntPtr]::Zero } | Select-Object -First 1
}

function Show-Log($folder = $install) {
    foreach ($log in 'setup.log', 'shell\app.log') {
        $file = Join-Path $folder $log
        if (Test-Path -LiteralPath $file) { Write-Host "--- $log"; Get-Content -LiteralPath $file -Tail 30 | Out-Host }
    }
}

# The app's web server answers only its own window, so the test asks through the page, over
# the browser's debugging protocol.
$driver = Join-Path $Root 'page.js'
Write-Text $driver @'
const { readFileSync } = require("node:fs");
const [port, file] = process.argv.slice(2);
const stop = (why) => {
  console.error(why);
  process.exit(1);
};
setTimeout(() => stop("The page did not answer."), 60000);
(async () => {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === "page" && /^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(t.url));
  if (!page) stop("No page of the app yet.");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  socket.onerror = () => stop("The debugging connection failed.");
  const params = { expression: readFileSync(file, "utf8"), awaitPromise: true, returnByValue: true };
  socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params }));
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    if (id !== 1) return;
    if (error || result.exceptionDetails) stop(JSON.stringify(error ?? result.exceptionDetails.exception?.description));
    process.stdout.write(JSON.stringify(result.result.value ?? null), () => process.exit(0));
  };
})().catch((error) => stop(error.message));
'@

function Page($script) {
    $file = Join-Path $Root 'page-script.js'
    Write-Text $file $script
    $was = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $answer = & $node $driver $script:debug $file 2>&1
    $code = $LASTEXITCODE
    $ErrorActionPreference = $was
    if ($code) { throw "The page: $answer" }
    "$answer" | ConvertFrom-Json
}

function Api($path, $method = 'GET', $body = '') {
    $more = if ($body) { ", body: JSON.stringify($body)" } else { '' }
    Page "fetch('$path', { method: '$method', headers: { 'X-Insa': '1', 'Content-Type': 'application/json' }$more }).then((r) => r.json())"
}

# Starts an installed app and waits for its page and its worker.
function Start-App($folder = $install) {
    Set-Bounds $folder
    $script:debug = Get-FreePort
    $script:shell = Start-Process -FilePath (Join-Path $folder 'app\insa-url.exe') -ArgumentList "--remote-debugging-port=$($script:debug)" -PassThru
    $ready = Wait-Until 180 { $script:shell.HasExited -or (Api '/api/health').ok }
    if ($ready -and -not $script:shell.HasExited) { return $true }
    Show-Log $folder
    $false
}

function Stop-App($folder = $install) {
    foreach ($process in Get-Running $folder) { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue }
    if (-not (Wait-Until 30 { -not (Get-Running $folder) })) { Check 'the app stops' $false }
    $script:shell = $null
}

# Quits the way closing the window does with "keep in the tray" off, and waits for
# everything it had started to be gone too.
function Close-App($folder = $install) {
    $window = Wait-Until 60 { Get-Window $folder }
    if (-not $window) { return $false }
    $null = [Insa.Windows]::PostMessage($window, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)   # WM_CLOSE
    $gone = [bool](Wait-Until 60 { -not (Get-Running $folder) })
    if (-not $gone) { Get-Running $folder | ForEach-Object { Write-Host "  still running: $($_.CommandLine)" }; Stop-App $folder }
    $script:shell = $null
    $gone
}

function Send-Clip($clip) {
    $data = [Convert]::ToBase64String([IO.File]::ReadAllBytes($clip))
    $reply = Page @"
(async () => {
  const form = new FormData();
  form.append('files', new File([Uint8Array.from(atob('$data'), (c) => c.charCodeAt(0))], 'clip.wav'));
  return (await fetch('/api/jobs/upload', { method: 'POST', headers: { 'X-Insa': '1' }, body: form })).json();
})()
"@
    $reply.created[0].id
}

function Get-Total { (Api '/api/jobs').total }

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

function Get-Update {
    $null = Api '/api/update/check' 'POST'
    Wait-Until 600 {
        $update = Api '/api/update'
        if ($update.state -ne 'checking' -and $update.state -ne 'downloading') { $update }
    }
}

# Asks the app to install, then waits for it to close and for a window to come back.
function Update-App {
    $old = $script:shell
    Set-Bounds
    $reply = Api '/api/update/install' 'POST'
    Check "install accepted ($($reply.state))" ($reply.state -eq 'installing')
    Check 'the old app closes by itself' ($old.WaitForExit(120000))
    $window = Wait-Until 900 { Get-Window }   # the old one has closed
    if (-not $window) { Show-Log }
    [bool]$window
}

# A setup file that downloads and checks out fine, and then fails.
function New-BrokenSetup {
    $broken = Join-Path $Root 'broken'
    New-Item -ItemType Directory -Force -Path $broken | Out-Null
    foreach ($name in 'install.ps1', 'ui.ps1', 'pack.cs') { Copy-Item -LiteralPath (Join-Path $Files $name) -Destination $broken }
    Write-Text (Join-Path $broken 'payload.lzms') 'not a package'
    $exe = Join-Path $broken 'setup.exe'
    $options = @('/nologo', '/target:winexe', '/platform:x64', "/out:$exe", '/reference:System.Windows.Forms.dll',
        "/win32manifest:$(Join-Path $PSScriptRoot 'setup.manifest')")
    foreach ($name in 'install.ps1', 'ui.ps1', 'pack.cs', 'payload.lzms') { $options += "/resource:$(Join-Path $broken $name),$name" }
    & (Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe') @options (Join-Path $PSScriptRoot 'setup.cs') | Out-Host
    $exe
}

# What the installed app of 0.1.2 does to update: runs the new setup file with the ids of
# its processes, which then close.
function Invoke-Update($setupFile, $folder) {
    Set-Bounds $folder
    $waits = 1..2 | ForEach-Object {
        Start-Process -FilePath $powershell -ArgumentList '-NoProfile', '-Command', 'Start-Sleep 3' -PassThru -WindowStyle Hidden
    }
    $arguments = "--update --dir `"$folder`" --wait $($waits[0].Id) --wait $($waits[1].Id)"
    $process = Start-Process -FilePath $setupFile -ArgumentList $arguments -PassThru
    $null = $process.Handle
    $process.WaitForExit()
    $process.ExitCode
}

# The folder 0.1.2 left behind, made from a fresh install: its programs are node.exe and
# launch.cmd, and its Python environment is named after the raw lock file.
function ConvertTo-OldLayout {
    Stop-App
    $app = Join-Path $install 'app'
    $name = Get-Content -LiteralPath "$app\venv.txt" -TotalCount 1
    $lock = (Get-FileHash -LiteralPath "$app\worker\uv.lock" -Algorithm SHA256).Hash.Substring(0, 10).ToLower()
    $oldName = $name -replace '^venv-[0-9a-f]{10}', "venv-$lock"
    if ($oldName -ne $name) { [IO.Directory]::Move("$install\runtime\$name", "$install\runtime\$oldName") }
    & "$system\cmd.exe" /c rd /s /q "$app"
    & "$system\cmd.exe" /c rd /s /q "$install\shell"
    New-Item -ItemType Directory -Force -Path "$app\bin", "$app\scripts" | Out-Null
    Copy-Item -LiteralPath $node -Destination "$app\bin\node.exe"
    # Stands for the old app: it says that it was started.
    Write-Text "$app\scripts\run.mjs" 'import { writeFileSync } from "node:fs"; writeFileSync(process.env.INSA_HOME + "/old-started.txt", "yes");'
    Set-Content -LiteralPath "$app\venv.txt" -Value $oldName -Encoding Ascii
    Set-Content -LiteralPath "$app\VERSION" -Value '0.1.2' -Encoding Ascii
    Write-Text "$install\launch.cmd" "@echo off`r`nset `"INSA_HOME=%~dp0.`"`r`n`"%~dp0app\bin\node.exe`" `"%~dp0app\scripts\run.mjs`"`r`n"
    $oldName
}

try {
    $outside = Join-Path $Root 'outside'
    New-Item -ItemType Directory -Force -Path $outside | Out-Null
    Set-Content -LiteralPath (Join-Path $outside 'keep.txt') -Value 'keep'

    Write-Host '== a download that fails leaves nothing that looks installed'
    $code = Install @{ Offline = $true; UvCache = (Join-Path $Root 'empty-cache') }
    Check 'setup reports failure' ($code -ne 0)
    Check 'no finished app' (-not (Test-Path -LiteralPath "$install\app"))
    Check 'no Start menu entry' (-not (Test-Path -LiteralPath "$startMenu\insa-url.lnk"))

    Write-Host '== first install, over the failed one'
    $clock = [Diagnostics.Stopwatch]::StartNew()
    Check 'setup succeeds' ((Install) -eq 0)
    Write-Host "        setup took $([int]$clock.Elapsed.TotalSeconds) s"
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut("$startMenu\insa-url.lnk")
    Check "the Start menu entry starts the app ($($shortcut.TargetPath))" ($shortcut.TargetPath -eq "$install\app\insa-url.exe")
    Check 'the uninstall entry' ((Test-Path -LiteralPath "$startMenu\Uninstall insa-url.lnk") -and (Test-Path "$uninstallKeys\$key"))
    Check 'no Node.js of its own' (-not (Test-Path -LiteralPath "$install\app\bin\node.exe"))
    $venv = "$install\runtime\$(Get-Content -LiteralPath "$install\app\venv.txt" -TotalCount 1)"
    Check 'Python is compiled already' ((Test-Path -LiteralPath "$venv\Lib\site-packages\fastapi\__pycache__") -and
        (Test-Path -LiteralPath "$install\app\worker\app\__pycache__"))
    Check 'nothing left over' (-not (Test-Path -LiteralPath "$install\app.new") -and -not (Test-Path -LiteralPath "$install\payload.tar"))
    if ($Cache -and (Test-Path -LiteralPath "$Cache\models")) {
        Copy-Item -LiteralPath "$Cache\models" -Destination "$install\models" -Recurse
    }

    Write-Host '== start and transcribe a spoken clip on the processor'
    $consoles = [Insa.Windows]::Consoles()
    $clock.Restart()
    Check 'app starts' (Start-App)
    Write-Host "        ready after $([int]$clock.Elapsed.TotalSeconds) s"
    Check 'the window is shown' ([bool](Wait-Until 30 { Get-Window }))
    if ($env:INSA_TEST_BOUNDS) {
        $box = New-Object Insa.Windows+Box
        $null = [Insa.Windows]::GetWindowRect((Get-Window), [ref]$box)
        $wanted = [int]($env:INSA_TEST_BOUNDS -split ',')[0]
        Check "the window is where it was asked to be ($($box.Left), $($box.Top))" ([Math]::Abs($box.Left - $wanted) -lt 200)
    }
    Check 'no console window' ([Insa.Windows]::Consoles() -le $consoles)
    Check 'the page is shown' ([bool](Wait-Until 30 { Page "document.body.innerText.trim().length > 0 && !!window.insa" }))
    $null = Api '/api/update' 'PUT' '{ auto: false }'   # no asking GitHub from a test
    Add-Type -AssemblyName System.Speech
    $clip = Join-Path $Root 'clip.wav'
    $voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
    $voice.SetOutputToWaveFile($clip)
    $voice.Speak('Paste a link and the words appear on your screen.')
    $voice.Dispose()
    $id = Send-Clip $clip
    Check 'upload accepted' ([bool]$id)
    $job = Wait-Until 1800 { $now = Api "/api/jobs/$id"; if ($now.status -eq 'done' -or $now.status -eq 'error') { $now } }
    Check "transcribed ($($job.status), $($job.device)) $($job.error.message)" ($job.status -eq 'done' -and $job.device -eq 'cpu')
    $text = (Api "/api/jobs/$id/transcript").original.text -join ' '
    Check "heard: $text" ($text -match 'words')
    $part = Page "fetch('/api/jobs/$id/audio', { headers: { Range: 'bytes=0-99' } }).then((r) => r.status + ' ' + r.headers.get('content-type'))"
    Check "audio serves ranges ($part)" ($part -like '206 audio/*')

    if ($env:GITHUB_ACTIONS -eq 'true') {
        # Not on a computer someone is using: it would replace what they had copied.
        $null = Page "setTimeout(() => location.assign('/t/$id'), 100)"
        $copied = Wait-Until 30 {
            $null = Page "[...document.querySelectorAll('button')].find((b) => /^Copy/.test(b.innerText.trim())).click()"
            Start-Sleep -Seconds 1
            $now = powershell.exe -NoProfile -STA -Command 'Get-Clipboard -Raw'
            if ("$now" -match 'words') { $true }
        }
        Check 'Copy puts the transcript on the clipboard' ([bool]$copied)

        $slides = Join-Path $install 'data\media\0123456789abcdef0123456789abcdef'
        New-Item -ItemType Directory -Force -Path $slides | Out-Null
        foreach ($number in 10, 2, 1) { Write-Text (Join-Path $slides "slide-$number.jpg") 'picture' }
        $said = Page "window.insa.copySlides('0123456789abcdef0123456789abcdef')"
        # Not named after a parameter of this script: PowerShell would take it for the same one.
        $pasted = (powershell.exe -NoProfile -STA -Command '(Get-Clipboard -Format FileDropList).Name') -join ' '
        Check "Images for a chat copies the files in order ($pasted)" ($said -and $pasted -eq 'slide-1.jpg slide-2.jpg slide-10.jpg')
        Remove-Item -Recurse -Force -LiteralPath $slides
    }

    $software = (Api '/api/folders' 'POST' "{ name: 'Software' }").id
    $front = (Api '/api/folders' 'POST' "{ name: 'Front end', parentId: '$software' }").id
    Check 'a transcript goes into a subfolder' ((Api "/api/jobs/$id/folder" 'PUT' "{ folderId: '$front' }").folderId -eq $front)
    Check 'the sidebar shows both folders' ([bool](Wait-Until 10 { Page "['Software', 'Front end'].every((name) => document.querySelector('.side-full').textContent.includes(name))" }))

    Write-Host '== quit, then open again'
    $null = Page 'window.insa.setSettings({ closeToTray: false })'
    Check 'quitting leaves no process' (Close-App)
    Check 'app starts again' (Start-App)
    Check 'transcript still there' ((Get-Total) -eq 1)
    Check 'and still in its folder' ((Api "/api/jobs/$id").folderId -eq $front)
    Stop-App

    Write-Host '== a pin from an older version still starts the app'
    Set-Bounds
    $pin = Start-Process -FilePath "$system\cmd.exe" -ArgumentList '/c', "`"$install\launch.cmd`"" -PassThru -WindowStyle Hidden
    Check 'launch.cmd closes' ($pin.WaitForExit(20000))
    Check 'the app opens' ([bool](Wait-Until 90 { Get-Window }))
    Stop-App

    Write-Host '== setup over the running app'
    if ($Cache -and -not (Test-Path -LiteralPath "$Cache\models")) {
        New-Item -ItemType Directory -Force -Path $Cache | Out-Null
        Copy-Item -LiteralPath "$install\models" -Destination "$Cache\models" -Recurse
    }
    Check 'app runs' (Start-App)
    Set-Content -LiteralPath "$install\app\VERSION" -Value '0.0.0-old'
    Set-Content -LiteralPath "$install\data\devices.json" -Value '{}'
    Check 'update succeeds' ((Install) -eq 0)
    Check 'the running app was stopped' ($script:shell.HasExited)
    Check 'new version in place' ((Get-Content -LiteralPath "$install\app\VERSION" -TotalCount 1) -ne '0.0.0-old')
    Check 'models and paired phones kept' ((Test-Path -LiteralPath "$install\models\transcribe") -and (Test-Path -LiteralPath "$install\data\devices.json"))
    Check 'starts after update' (Start-App)
    Check 'transcript kept' ((Get-Total) -eq 1)
    Stop-App

    Write-Host '== setup that fails leaves the old version working'
    $code = Install @{ Offline = $true; Nvidia = 'yes'; UvCache = (Join-Path $Root 'empty-cache-2') }
    Check 'update reports failure' ($code -ne 0)
    Check 'old version still starts' (Start-App)
    Check 'transcript untouched' ((Get-Total) -eq 1)
    Stop-App

    Write-Host '== the app updates itself'
    $version = Get-Content -LiteralPath "$install\app\VERSION" -TotalCount 1
    $setupFile = Join-Path (Split-Path -Parent $Files) 'insa-url-windows.exe'
    $brokenExe = New-BrokenSetup
    $site = Join-Path $Root 'site'
    New-Item -ItemType Directory -Force -Path (Join-Path $site 'releases'), (Join-Path $site "download\v$version") | Out-Null
    $sourcePort = Get-FreePort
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
    $script:releases = Start-Process -FilePath $node -ArgumentList "`"$serverScript`"", $sourcePort -PassThru -WindowStyle Hidden
    $env:INSA_UPDATE_SOURCE = $source
    $realKey = "$uninstallKeys\insa-url"
    $real = (Get-ItemProperty -Path $realKey -ErrorAction SilentlyContinue) | Out-String

    Set-Content -LiteralPath "$install\app\VERSION" -Value '0.0.1'
    Publish $brokenExe
    Check 'starts as an older version' (Start-App)
    $update = Get-Update
    Check "update found and downloaded ($($update.state), $($update.latest)) $($update.error.message)" ($update.state -eq 'ready' -and $update.latest -eq $version)
    Check 'the old version opens again after a failed update' (Update-App)
    Check 'and quits' (Close-App)
    Check 'starts' (Start-App)
    $update = Api '/api/update'
    Check "still the old version ($($update.version))" ($update.version -eq '0.0.1')
    Check "the reason is told: $($update.error.message)" ($update.error.code -eq 'update_failed' -and $update.error.message -match 'damaged')
    Check 'transcript untouched' ((Get-Total) -eq 1)
    Stop-App

    Publish $setupFile
    Check 'starts again' (Start-App)
    $update = Get-Update
    Check "the good update is ready ($($update.state)) $($update.error.message)" ($update.state -eq 'ready' -and -not $update.error)
    Check 'the new version opens by itself' (Update-App)
    Check 'and quits' (Close-App)
    Check 'starts' (Start-App)
    $update = Api '/api/update'
    Check "now $($update.version), no error" ($update.version -eq $version -and -not $update.error)
    Check 'transcript kept' ((Get-Total) -eq 1)
    Check 'models kept' (Test-Path -LiteralPath "$install\models\transcribe")
    Check 'uninstall key follows' ((Get-ItemProperty "$uninstallKeys\$key").DisplayVersion -eq $version)
    Stop-App
    Remove-Item Env:INSA_UPDATE_SOURCE

    Write-Host '== update from the folder layout of 0.1.2'
    $oldName = ConvertTo-OldLayout
    $database = (Get-FileHash -LiteralPath "$install\data\insa.db").Hash
    $env:UV_OFFLINE = '1'   # its environment fits, so nothing may be downloaded
    $record = Get-Content -Raw -LiteralPath "$install\install.json"
    foreach ($case in @(@($brokenExe, $record, 'a damaged setup file'),
            @($setupFile, ($record -replace '"nvidia":\s*"no"', '"nvidia": "yes"'), 'a download that fails'))) {
        Remove-Item -LiteralPath "$install\old-started.txt", "$install\data\update-result.txt" -ErrorAction SilentlyContinue
        Write-Text "$install\install.json" $case[1]
        Check "$($case[2]): setup reports it" ((Invoke-Update $case[0] $install) -ne 0)
        Check 'the old app is opened again' ([bool](Wait-Until 30 { Test-Path -LiteralPath "$install\old-started.txt" }))
        Check "the reason: $(Get-Content -LiteralPath "$install\data\update-result.txt" -ErrorAction SilentlyContinue)" (Test-Path -LiteralPath "$install\data\update-result.txt")
        Check 'the old version is whole' ((Test-Path -LiteralPath "$install\app\bin\node.exe") -and
            (Test-Path -LiteralPath "$install\runtime\$oldName\.complete") -and -not (Test-Path -LiteralPath "$install\app.new"))
    }
    Write-Text "$install\install.json" $record
    Remove-Item -LiteralPath "$install\old-started.txt"
    Check 'the good setup file succeeds' ((Invoke-Update $setupFile $install) -eq 0)
    Remove-Item Env:UV_OFFLINE
    Check 'the app opens' ([bool](Wait-Until 90 { Get-Window }))
    Stop-App
    Check 'its Python environment is used again' ((Get-Content -LiteralPath "$install\app\venv.txt" -TotalCount 1) -eq $oldName)
    Check 'node.exe is gone' (-not (Test-Path -LiteralPath "$install\app\bin\node.exe"))
    Check 'launch.cmd starts the new app' ((Get-Content -Raw -LiteralPath "$install\launch.cmd") -match 'insa-url\.exe')
    Check 'transcripts, phones and models kept' ((Test-Path -LiteralPath "$install\data\insa.db") -and
        (Test-Path -LiteralPath "$install\data\devices.json") -and (Test-Path -LiteralPath "$install\models\transcribe"))
    Check 'starts' (Start-App)
    Check 'transcript kept' ((Get-Total) -eq 1)
    Check 'no other install was touched' (((Get-ItemProperty -Path $realKey -ErrorAction SilentlyContinue) | Out-String) -eq $real)

    Write-Host '== uninstall, keeping transcripts'
    # Opening at login, switched on in the app, unless this computer has such an entry.
    $loginTested = -not (Get-ItemProperty -Path $run).$loginName
    if ($loginTested) {
        $null = Page 'window.insa.setSettings({ openAtLogin: true })'
        Check 'the app can open at login' ([bool](Wait-Until 10 { "$((Get-ItemProperty -Path $run).$loginName)" -match [regex]::Escape($install) }))
    }
    $foreign = -not (Get-ItemProperty -Path $run).'com.kagusoftware.insa-url'
    if ($foreign) { Set-ItemProperty -Path $run -Name 'com.kagusoftware.insa-url' -Value '"C:\elsewhere\insa-url.exe"' }
    Stop-App
    & "$system\cmd.exe" /c mklink /J "$install\data\media\linked" "$outside" | Out-Null
    Uninstall
    Check 'program removed' (-not (Test-Path -LiteralPath "$install\app") -and -not (Test-Path -LiteralPath "$install\runtime"))
    Check 'models and window settings removed' (-not (Test-Path -LiteralPath "$install\models") -and -not (Test-Path -LiteralPath "$install\shell"))
    Check 'database kept' (Test-Path -LiteralPath "$install\data\insa.db")
    Check 'paired phones forgotten' (-not (Test-Path -LiteralPath "$install\data\devices.json"))
    Check 'Start menu cleared' (-not (Test-Path -LiteralPath "$startMenu\insa-url.lnk"))
    Check 'uninstall key cleared' (-not (Test-Path "$uninstallKeys\$key"))
    if ($loginTested) { Check 'login entry removed' (-not (Get-ItemProperty -Path $run).$loginName) }
    if ($foreign) {
        Check "another folder's login entry stays" ([bool](Get-ItemProperty -Path $run).'com.kagusoftware.insa-url')
        Remove-ItemProperty -Path $run -Name 'com.kagusoftware.insa-url'
    }

    Write-Host '== reinstall, then uninstall everything'
    Check 'setup accepts the folder' ((Install) -eq 0)
    Uninstall -extra '-RemoveData'
    Check 'install folder gone' (-not (Test-Path -LiteralPath $install))
    Check 'nothing outside was deleted' (Test-Path -LiteralPath "$outside\keep.txt")

    # --- the real thing: a published version that ran in a browser updates itself ---------
    Write-Host '== update from the published 0.1.2'
    # It can only run on its fixed ports.
    if ($env:INSA_TEST_BOUNDS) {
        Write-Host '  SKIPPED: the published setup window and console open on the main screen.'
    } elseif ((Test-Port 3000) -or (Test-Port 8210)) {
        if ($env:GITHUB_ACTIONS -eq 'true') { Check 'ports 3000 and 8210 are free' $false }
        else { Write-Host '  SKIPPED: ports 3000 or 8210 are in use on this computer.' }
    } else {
        if (-not $Old) {
            $Old = Join-Path $Root 'published\insa-url-windows.exe'
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Old) | Out-Null
            $releasesUrl = 'https://github.com/KaguSoftware/insta-tcp/releases/download'
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            # 0.1.1 stands in while 0.1.2 is not published.
            foreach ($tag in 'v0.1.2', 'v0.1.1') {
                try { Invoke-WebRequest -Uri "$releasesUrl/$tag/insa-url-windows.exe" -OutFile $Old -UseBasicParsing } catch { continue }
                $sum = "$Old.sha256"
                Invoke-WebRequest -Uri "$releasesUrl/$tag/insa-url-windows.exe.sha256" -OutFile $sum -UseBasicParsing
                Check "downloaded $tag, checksum right" ((Get-Content -Raw $sum).StartsWith((Get-FileHash $Old).Hash.ToLower()))
                break
            }
        }
        $install = Join-Path $Root 'old install'
        $startMenu = Join-Path $Root 'startmenu-old'
        $key = 'insa-url-test-old'
        $base = 'http://127.0.0.1:3000'
        New-Item -ItemType Directory -Force -Path $install | Out-Null
        Set-Content -LiteralPath "$install\.insa-url-install" -Value 'insa-url' -Encoding Ascii
        @{ registryName = $key; startMenu = $startMenu; nvidia = 'no' } | ConvertTo-Json |
            Set-Content -LiteralPath "$install\install.json" -Encoding UTF8
        if ($Cache -and (Test-Path -LiteralPath "$Cache\models")) {
            Copy-Item -LiteralPath "$Cache\models" -Destination "$install\models" -Recurse
        }
        function Test-Old { try { (Invoke-RestMethod "$base/api/health" -TimeoutSec 10).ok } catch { $false } }
        # launch.cmd runs in a cmd.exe from Windows, which is not under the install folder.
        function Stop-Old {
            Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" | Where-Object { "$($_.CommandLine)".Contains("$install\launch.cmd") } |
                ForEach-Object { & "$system\taskkill.exe" /PID $_.ProcessId /T /F | Out-Null }
            Stop-App
            $null = Wait-Until 30 { -not (Test-Port 3000) -and -not (Test-Port 8210) }
        }
        function Start-Old {
            $env:INSA_UPDATE_SOURCE = $source
            $env:INSA_NO_OPEN = '1'
            Start-Process -FilePath "$system\cmd.exe" -ArgumentList '/c', "`"$install\launch.cmd`"" -WindowStyle Hidden
            [bool](Wait-Until 180 { Test-Old })
        }
        function Get-OldJson($path) { Invoke-RestMethod "$base$path" -TimeoutSec 30 }
        function Send-Old($path) { Invoke-RestMethod "$base$path" -Method Post -Headers @{ 'X-Insa' = '1' } -TimeoutSec 30 }
        function Get-OldProcess {
            Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess
        }
        function Update-Old {
            $null = Send-Old '/api/update/check'
            $update = Wait-Until 600 { $u = Get-OldJson '/api/update'; if ($u.state -ne 'checking' -and $u.state -ne 'downloading') { $u } }
            Check "update downloaded ($($update.state), $($update.latest)) $($update.error.message)" ($update.state -eq 'ready')
            $before = Get-OldProcess
            $null = Send-Old '/api/update/install'
            # A setup that fails at once has it open again before anyone sees it closed.
            Check "the old app closes (process $before)" ($before -and [bool](Wait-Until 120 { (Get-OldProcess) -ne $before }))
        }

        $env:INSA_NO_OPEN = '1'   # so that a stopped launch.cmd does not wait for a key
        # The published setup file takes no options; this is how its own updates run it.
        Check 'the published version installs' ((Invoke-Update $Old $install) -eq 0)
        Check 'and runs' ([bool](Wait-Until 180 { Test-Old }))
        $reply = & "$system\curl.exe" -sS -H 'X-Insa: 1' -F "files=@$clip" "$base/api/jobs/upload" | ConvertFrom-Json
        $id = $reply.created[0].id
        $job = Wait-Until 1800 { $now = Get-OldJson "/api/jobs/$id"; if ($now.status -eq 'done' -or $now.status -eq 'error') { $now } }
        Check "it transcribes ($($job.status))" ($job.status -eq 'done')
        $text = (Get-OldJson "/api/jobs/$id/transcript").original.text -join ' '
        $venvName = Get-Content -LiteralPath "$install\app\venv.txt" -TotalCount 1
        $lock = { [IO.File]::ReadAllText("$install\app\worker\uv.lock") -replace "`r", '' -replace '(?m)(^name = "insa-url-worker"\n)version = .*\n', '$1' }
        $before = & $lock
        Stop-Old
        Set-Content -LiteralPath "$install\app\VERSION" -Value '0.0.1'   # so that this build is newer

        Publish $brokenExe
        Check 'starts' (Start-Old)
        Update-Old
        Check 'the old version opens again after a failed update' ([bool](Wait-Until 600 { Test-Old }))
        $update = Get-OldJson '/api/update'
        Check "still the old one, and told why: $($update.error.message)" ($update.version -eq '0.0.1' -and $update.error.message -match 'damaged')
        Stop-Old

        Publish $setupFile
        Check 'starts again' (Start-Old)
        Update-Old
        Remove-Item Env:INSA_UPDATE_SOURCE, Env:INSA_NO_OPEN
        $opened = [bool](Wait-Until 900 { Get-Window })
        if (-not $opened) { Show-Log }
        Check 'the desktop app opens' $opened
        Stop-Old
        Check 'nothing listens on the old ports' (-not (Test-Port 3000) -and -not (Test-Port 8210))
        if ((& $lock) -eq $before) {
            Check 'no package changed, so its environment is used again' ((Get-Content -LiteralPath "$install\app\venv.txt" -TotalCount 1) -eq $venvName)
        }
        Check 'models kept' (Test-Path -LiteralPath "$install\models\transcribe")
        Check 'starts' (Start-App)
        $update = Api '/api/update'
        Check "now $($update.version), no error" ($update.version -eq $version -and -not $update.error)
        Check 'transcript kept, word for word' (((Api "/api/jobs/$id/transcript").original.text -join ' ') -eq $text)
        Stop-App
        Uninstall $install $key $startMenu '-RemoveData'
        Check 'uninstalled' (-not (Test-Path -LiteralPath $install))
    }

    # --- and the last version before highlights, notes and on-screen text ------------------
    Write-Host '== update from the published 0.3.0'
    if ($env:INSA_TEST_BOUNDS) {
        Write-Host '  SKIPPED: the published setup window opens on the main screen.'
    } else {
        $last = Join-Path $Root 'published-0.3.0\insa-url-windows.exe'
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $last) | Out-Null
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $from = 'https://github.com/KaguSoftware/insta-tcp/releases/download/v0.3.0/insa-url-windows.exe'
        Invoke-WebRequest -Uri $from -OutFile $last -UseBasicParsing
        Invoke-WebRequest -Uri "$from.sha256" -OutFile "$last.sha256" -UseBasicParsing
        Check 'downloaded, checksum right' ((Get-Content -Raw "$last.sha256").StartsWith((Get-FileHash $last).Hash.ToLower()))
        $install = Join-Path $Root 'old install'
        $startMenu = Join-Path $Root 'startmenu-old'
        $key = 'insa-url-test-old'
        New-Item -ItemType Directory -Force -Path $install | Out-Null
        Set-Content -LiteralPath "$install\.insa-url-install" -Value 'insa-url' -Encoding Ascii
        @{ registryName = $key; startMenu = $startMenu; nvidia = 'no' } | ConvertTo-Json |
            Set-Content -LiteralPath "$install\install.json" -Encoding UTF8
        if ($Cache -and (Test-Path -LiteralPath "$Cache\models")) {
            Copy-Item -LiteralPath "$Cache\models" -Destination "$install\models" -Recurse
        }
        $env:INSA_UPDATE_SOURCE = $source
        Publish $setupFile
        Check '0.3.0 installs' ((Invoke-Update $last $install) -eq 0)
        $null = Wait-Until 90 { Get-Window }
        Stop-App
        Check 'it starts' (Start-App)
        $id = Send-Clip $clip
        $job = Wait-Until 1800 { $now = Api "/api/jobs/$id"; if ($now.status -eq 'done' -or $now.status -eq 'error') { $now } }
        Check "it transcribes ($($job.status))" ($job.status -eq 'done')
        $text = (Api "/api/jobs/$id/transcript").original.text -join ' '
        $parent = (Api '/api/folders' 'POST' "{ name: 'Software' }").id
        $child = (Api '/api/folders' 'POST' "{ name: 'Front end', parentId: '$parent' }").id
        $null = Api "/api/jobs/$id/folder" 'PUT' "{ folderId: '$child' }"
        $update = Get-Update
        Check "it is offered this version ($($update.version) to $($update.latest), $($update.state)) $($update.error.message)" ($update.version -eq '0.3.0' -and $update.state -eq 'ready')
        Check 'the new version opens by itself' (Update-App)
        Stop-App
        Remove-Item Env:INSA_UPDATE_SOURCE
        Check 'starts' (Start-App)
        $update = Api '/api/update'
        Check "now $($update.version), no error" ($update.version -eq $version -and -not $update.error)
        Check 'transcript kept, word for word' (((Api "/api/jobs/$id/transcript").original.text -join ' ') -eq $text)
        Check 'and in its folder' ((Api "/api/jobs/$id").folderId -eq $child)
        $folders = @((Api '/api/folders').folders)
        Check 'folders kept' ($folders.Count -eq 2 -and ($folders | Where-Object { $_.id -eq $child }).parentId -eq $parent)
        $null = Api '/api/jobs/batch' 'POST' "{ ids: ['$id'], action: 'used', used: true }"
        Check 'the old transcript can be marked as used' ([bool](Api "/api/jobs/$id").usedAt)
        Stop-App
        Uninstall $install $key $startMenu '-RemoveData'
        Check 'uninstalled again' (-not (Test-Path -LiteralPath $install))
    }
} finally {
    Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" |
        Where-Object { "$($_.CommandLine)".Contains("$Root\old install\launch.cmd") } |
        ForEach-Object { & "$system\taskkill.exe" /PID $_.ProcessId /T /F | Out-Null }
    foreach ($folder in (Join-Path $Root 'install here'), (Join-Path $Root 'old install')) { Stop-App $folder }
    if ($script:releases -and -not $script:releases.HasExited) { Stop-Process -Id $script:releases.Id -Force }
    Remove-Item -Path "$uninstallKeys\insa-url-test", "$uninstallKeys\insa-url-test-old" -ErrorAction SilentlyContinue
    foreach ($name in $loginName, 'com.kagusoftware.insa-url') {
        if ("$((Get-ItemProperty -Path $run).$name)".Contains($Root)) { Remove-ItemProperty -Path $run -Name $name }
    }
    # A shortcut Electron may have made for this test's notifications.
    $own = Join-Path (Split-Path -Parent $realLink) "$loginName.lnk"
    if ("$(Get-LinkTarget $own)".StartsWith($Root)) { Remove-Item -LiteralPath $own -Force }
    Check "the real Start menu entry is as it was" ((Get-LinkTarget $realLink) -eq $realTarget)
    # What Windows was told about notifications by the copies this test ran.
    if (-not $hadNotify -and (Test-Path $notifyKey)) { Remove-Item -Path $notifyKey -Recurse -Force }
}
Write-Host ''
if ($script:failed) { Write-Host "$($script:failed) check(s) failed. Files left in $Root"; exit 1 }
& "$system\cmd.exe" /c rd /s /q "$Root"
Write-Host 'All checks passed.'
