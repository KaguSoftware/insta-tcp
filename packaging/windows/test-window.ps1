# Clicks through the real setup and uninstall windows, the way a person would, and takes
# pictures of them. For a throwaway GitHub runner only: it installs to the normal place.
#   powershell -ExecutionPolicy Bypass -File packaging\windows\test-window.ps1 -Pictures <folder>
[CmdletBinding()]
param(
    [string]$Exe = '',
    [Parameter(Mandatory)][string]$Pictures
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'This test only runs on GitHub Actions.' }
if (-not $Exe) { $Exe = Join-Path (Split-Path -Parent $PSScriptRoot) 'out\windows\insa-url-windows.exe' }
$install = Join-Path $env:LOCALAPPDATA 'insa-url'
$startMenu = [Environment]::GetFolderPath('Programs')
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\insa-url'
$health = 'http://127.0.0.1:3000/api/health'
New-Item -ItemType Directory -Force -Path $Pictures | Out-Null
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
Add-Type -Namespace Insa -Name Mouse -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
'@
$null = [Insa.Mouse]::SetProcessDPIAware()
$children = [Windows.Automation.TreeScope]::Children
$descendants = [Windows.Automation.TreeScope]::Descendants
$anything = [Windows.Automation.Condition]::TrueCondition
$script:shot = 0

function Save-Picture($name) {
    $script:shot++
    $area = [Windows.Forms.SystemInformation]::VirtualScreen
    $image = New-Object Drawing.Bitmap $area.Width, $area.Height
    $canvas = [Drawing.Graphics]::FromImage($image)
    $canvas.CopyFromScreen($area.Location, [Drawing.Point]::Empty, $area.Size)
    $image.Save((Join-Path $Pictures ('{0:d2}-{1}.png' -f $script:shot, $name)))
    # TEMPORARY: small copy in the log
    $small = New-Object Drawing.Bitmap $image, 1024, ([int](1024 * $area.Height / $area.Width))
    $memory = New-Object IO.MemoryStream
    $small.Save($memory, [Drawing.Imaging.ImageFormat]::Jpeg)
    Write-Host "PICTURE $name $([Convert]::ToBase64String($memory.ToArray()))"
    $canvas.Dispose()
    $image.Dispose()
}

function Fail($what) {
    Save-Picture 'failed'
    foreach ($window in [Windows.Automation.AutomationElement]::RootElement.FindAll($children, $anything)) {
        try { Write-Host ('  on screen: {0} [{1}] process {2}' -f $window.Current.Name, $window.Current.ClassName, $window.Current.ProcessId) } catch { }
    }
    Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'insa-url' } |
        ForEach-Object { Write-Host "  running: $($_.ProcessId) $($_.CommandLine)" }
    Get-Content -LiteralPath "$install\setup.log" -Tail 40 -ErrorAction SilentlyContinue | Out-Host
    throw $what
}

function Wait-For($what, [int]$seconds, [scriptblock]$test) {
    $until = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $until) {
        $found = try { & $test } catch { $null }   # a window can vanish while it is read
        if ($found) { Write-Host "  ok    $what"; return $found }
        Start-Sleep -Milliseconds 300
    }
    Fail "Did not happen within $seconds seconds: $what"
}

# Only windows a person can see.
function Find-Window($title) {
    foreach ($window in [Windows.Automation.AutomationElement]::RootElement.FindAll($children, $anything)) {
        try { $about = $window.Current } catch { continue }   # it closed just now
        if ($about.Name -eq $title -and $about.ClassName -like 'WindowsForms*' -and -not $about.IsOffscreen) { return $window }
    }
}

function Find-Button($title, $button) {
    $window = Find-Window $title
    if (-not $window) { return }
    foreach ($item in $window.FindAll($descendants, $anything)) {
        if ($item.Current.Name -eq $button -and $item.Current.ClassName -like '*BUTTON*') { return $item }
    }
}

# A real click with the mouse, at a point on the screen.
function Click-At([int]$x, [int]$y) {
    $null = [Insa.Mouse]::SetCursorPos($x, $y)
    Start-Sleep -Milliseconds 200
    [Insa.Mouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)   # left button down
    Start-Sleep -Milliseconds 80
    [Insa.Mouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)   # and up
}

function Click($title, $button, [int]$seconds) {
    $item = Wait-For "button '$button'" $seconds { Find-Button $title $button }
    Save-Picture ($button -replace '\W', '-')
    $box = $item.Current.BoundingRectangle
    Click-At ($box.X + $box.Width / 2) ($box.Y + $box.Height / 2)
}

$setup = 'insa-url setup'
$removal = 'Uninstall insa-url'

Write-Host '== close the window in the middle of setup'
Start-Process -FilePath $Exe
$window = Wait-For 'the setup window is visible' 120 { Find-Window $setup }
$null = Wait-For 'the download has begun' 120 { Test-Path -LiteralPath "$install\runtime" }
Save-Picture 'progress'
$box = $window.Current.BoundingRectangle
Click-At ($box.Right - 24) ($box.Top + 16)   # the X in the corner
$null = Wait-For 'the window is gone' 60 { -not (Find-Window $setup) }
$null = Wait-For 'nothing is left running' 60 {
    -not (Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'install\.ps1' -or "$($_.ExecutablePath)".StartsWith("$install\") })
}
if (Test-Path -LiteralPath "$install\app\venv.txt") { Fail 'Setup was closed but looks finished.' }

Write-Host '== set up again and open the app from the window'
Start-Process -FilePath $Exe
$null = Wait-For 'the setup window is visible' 120 { Find-Window $setup }
Click $setup 'Open insa-url' 900
$null = Wait-For 'the app answers' 180 { (Invoke-RestMethod -Uri $health -TimeoutSec 5).ok }
Start-Sleep -Seconds 5
Save-Picture 'app'

Write-Host '== update while it runs'
Start-Process -FilePath $Exe
Click $setup 'Close and update' 120
Click $setup 'Close' 600
$null = Wait-For 'the window is gone' 60 { -not (Find-Window $setup) }

Write-Host '== uninstall from the Start menu'
Start-Process -FilePath (Join-Path $startMenu 'Uninstall insa-url.lnk')
Click $removal 'Uninstall' 60
Click $removal 'Delete them' 60
Click $removal 'Close' 180
$null = Wait-For 'the folder is gone' 60 { -not (Test-Path -LiteralPath $install) }
if ((Test-Path $key) -or (Test-Path -LiteralPath (Join-Path $startMenu 'insa-url.lnk'))) { Fail 'Something was left behind.' }
Write-Host 'The setup window works.'
