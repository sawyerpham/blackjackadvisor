$ErrorActionPreference = 'Stop'
$installers = @(Get-ChildItem 'desktop/target/release/bundle/nsis/*-setup.exe')
if ($installers.Count -ne 1) { throw 'Expected one NSIS installer.' }
$installer = $installers[0]
$destination = Join-Path $env:RUNNER_TEMP ("Blackjack Advisor " + [guid]::NewGuid())

function Invoke-CheckedProgram([string]$Path, [string]$Options) {
    $stdout = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString() + '.out')
    $stderr = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString() + '.err')
    $child = Start-Process -FilePath $Path -ArgumentList $Options -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    if (-not $child.WaitForExit(180000)) { throw "Program timed out: $Path" }
    $child.WaitForExit()
    Get-Content $stdout
    Get-Content $stderr
    if ($child.ExitCode -ne 0) { throw "Program exited with $($child.ExitCode): $Path" }
}

Invoke-CheckedProgram $installer.FullName "/S /D=$destination"
try {
    foreach ($file in @('blackjack-advisor.exe','bridge/node.exe','bridge/chromium/chrome.exe','bridge/auto-stop.exe','bridge/tools/table-bridge.js')) {
        if (-not (Test-Path -LiteralPath (Join-Path $destination $file))) { throw "Missing file $file" }
    }
    $manifest = Get-Content -Raw 'desktop/target/release/bridge-files.json' | ConvertFrom-Json
    foreach ($entry in $manifest) {
        $file = Join-Path $destination 'bridge' $entry.file
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing bundled resource $file" }
        if ((Get-Item -Force -LiteralPath $file).Length -ne $entry.size) { throw "Size mismatch for $file" }
    }
    Write-Host "Verified $($manifest.Count) installed resources"
    Invoke-CheckedProgram (Join-Path $destination 'bridge/auto-stop.exe') '--self-test'
    Invoke-CheckedProgram (Join-Path $destination 'blackjack-advisor.exe') '--self-test'
} finally {
    Invoke-CheckedProgram (Join-Path $destination 'uninstall.exe') '/S'
}
$application = Join-Path $destination 'blackjack-advisor.exe'
$deadline = (Get-Date).AddSeconds(30)
while ((Test-Path -LiteralPath $application) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 250 }
if (Test-Path -LiteralPath $application) { throw 'Uninstall failed' }
New-Item -ItemType Directory -Force artifacts | Out-Null
Copy-Item -LiteralPath $installer.FullName -Destination artifacts
