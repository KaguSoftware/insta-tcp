# The small dark window that setup and uninstall report in. Dot-sourced by both.
# With -Quiet no window is made and everything goes to the console.

$script:form = $null
$script:closed = $false
$script:answer = $null

function New-Colour($hex) { [Drawing.ColorTranslator]::FromHtml($hex) }

function New-Label($top, $height, $size, $colour) {
    $label = New-Object Windows.Forms.Label
    $label.SetBounds(32, $top, 456, $height)
    $label.Font = New-Object Drawing.Font('Segoe UI', $size)
    $label.ForeColor = New-Colour $colour
    $label.UseMnemonic = $false
    $script:form.Controls.Add($label)
    $label
}

function Open-Window($title, $folder) {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    [Windows.Forms.Application]::EnableVisualStyles()
    $form = New-Object Windows.Forms.Form
    $form.Text = $title
    $form.ClientSize = New-Object Drawing.Size(520, 300)
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedSingle'
    $form.MaximizeBox = $false
    $form.BackColor = New-Colour '#141413'
    $form.AutoScaleDimensions = New-Object Drawing.SizeF(96, 96)
    $form.AutoScaleMode = 'Dpi'
    $icon = Join-Path $folder 'insa-url.ico'
    if (Test-Path -LiteralPath $icon) { $form.Icon = New-Object Drawing.Icon($icon) }
    $script:form = $form

    $picture = Join-Path $folder 'logo-dark.png'
    if (Test-Path -LiteralPath $picture) {
        $box = New-Object Windows.Forms.PictureBox
        $box.SetBounds(32, 32, 200, 52)
        $box.SizeMode = 'Zoom'
        # Read through memory so the file is not held open while folders are removed.
        $bytes = [IO.File]::ReadAllBytes($picture)
        $box.Image = [Drawing.Image]::FromStream((New-Object IO.MemoryStream(, $bytes)))
        $form.Controls.Add($box)
    }
    $script:status = New-Label 112 52 11 '#e8e5dc'
    $script:detail = New-Label 172 38 9 '#8f8c83'
    $script:track = New-Object Windows.Forms.Panel
    $script:track.SetBounds(32, 218, 456, 3)
    $script:track.BackColor = New-Colour '#2b2a27'
    $script:block = New-Object Windows.Forms.Panel
    $script:block.SetBounds(0, 0, 96, 3)
    $script:block.BackColor = New-Colour '#d0cdc2'
    $script:track.Controls.Add($script:block)
    $form.Controls.Add($script:track)
    $form.add_FormClosing({ $script:closed = $true })
    $form.Show()
    $form.Activate()
    Update-Window
}

function Update-Window {
    if (-not $script:form) { return }
    [Windows.Forms.Application]::DoEvents()
}

function Say($text) {
    Write-Host "  $text"
    if ($script:form) { $script:status.Text = $text; $script:detail.Text = ''; Update-Window }
}

# Shows buttons and waits. The last one is the safe choice: closing the window picks it.
function Ask($question, [string[]]$choices) {
    Say $question
    $script:answer = $null
    $script:track.Visible = $false
    $right = 488
    $buttons = foreach ($choice in $choices[($choices.Count - 1)..0]) {
        $button = New-Object Windows.Forms.Button
        $button.Text = $choice
        $button.Font = New-Object Drawing.Font('Segoe UI', 9.5)
        $width = [Math]::Max(96, [Windows.Forms.TextRenderer]::MeasureText($choice, $button.Font).Width + 36)
        $right -= $width
        $button.SetBounds($right, 240, $width, 34)
        $right -= 10
        $button.FlatStyle = 'Flat'
        $button.FlatAppearance.BorderColor = New-Colour '#4a4843'
        $button.ForeColor = New-Colour '#e8e5dc'
        $button.add_Click({ param($sender) $script:answer = $sender.Text })
        $script:form.Controls.Add($button)
        $button
    }
    while (-not $script:answer -and -not $script:closed) { Update-Window; Start-Sleep -Milliseconds 30 }
    foreach ($button in $buttons) { $script:form.Controls.Remove($button) }
    if ($script:closed) { return $choices[-1] }
    $script:track.Visible = $true
    $script:answer
}

# Runs a program without a console of its own, showing its latest line. Returns its exit code.
function Invoke-Tool($program, [string[]]$arguments, $log) {
    if (-not $script:form) {
        & $program @arguments | Out-Host
        return $LASTEXITCODE
    }
    $quoted = $arguments | ForEach-Object { if ($_ -match '[\s,;]') { '"' + $_ + '"' } else { $_ } }
    $process = Start-Process -FilePath $program -ArgumentList $quoted -NoNewWindow -PassThru `
        -RedirectStandardOutput "$log.out" -RedirectStandardError $log
    $null = $process.Handle   # without this, ExitCode stays empty
    $step = 0
    while (-not $process.HasExited) {
        $step++
        $script:block.Left = (($step * 6) % 552) - 96
        if ($step % 10 -eq 0) {
            $line = Get-Content -LiteralPath $log -Tail 1 -ErrorAction SilentlyContinue
            if ($line) { $script:detail.Text = "$line".Trim() }
        }
        Update-Window
        if ($script:closed) {
            & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID $process.Id /T /F | Out-Null
            throw 'Setup was closed.'
        }
        Start-Sleep -Milliseconds 30
    }
    $process.WaitForExit()
    $process.ExitCode
}

function Close-Window {
    if ($script:form) { $script:form.Close(); $script:form = $null }
}
