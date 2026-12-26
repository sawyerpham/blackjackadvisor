$ErrorActionPreference = 'Stop'
$installers = @(Get-ChildItem 'desktop/target/release/bundle/nsis/*-setup.exe')
if ($installers.Count -ne 1) { throw 'Expected one NSIS installer.' }
$installer = $installers[0]
$destination = Join-Path $env:RUNNER_TEMP ("Blackjack Advisor " + [guid]::NewGuid())

function Invoke-CheckedProgram([string]$Path, [string]$Options) {
    $child = Start-Process -FilePath $Path -ArgumentList $Options -PassThru
    if (-not $child.WaitForExit(180000)) { throw "Program timed out: $Path" }
    if ($child.ExitCode -ne 0) { throw "Program exited with $($child.ExitCode): $Path" }
}

Invoke-CheckedProgram $installer.FullName "/S /D=$destination"
try {
    foreach ($file in @('blackjack-advisor.exe','bridge/node.exe','bridge/chromium/chrome.exe','bridge/auto-stop.exe','bridge/tools/table-bridge.js')) {
        if (-not (Test-Path -LiteralPath (Join-Path $destination $file))) { throw "Missing file $file" }
    }
    Invoke-CheckedProgram (Join-Path $destination 'blackjack-advisor.exe') '--self-test'
} finally {
    Invoke-CheckedProgram (Join-Path $destination 'uninstall.exe') '/S'
}
if (Test-Path -LiteralPath (Join-Path $destination 'blackjack-advisor.exe')) { throw 'Uninstall failed' }
New-Item -ItemType Directory -Force artifacts | Out-Null
Copy-Item -LiteralPath $installer.FullName -Destination artifacts
