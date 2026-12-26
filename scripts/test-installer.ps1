$ErrorActionPreference = 'Stop'
$installer = Get-Item 'desktop/target/release/updates/Blackjack-Advisor-Windows-x64-setup.exe'
$compact = Get-Item 'desktop/target/release/updates/Update-Windows-x64.exe'
if ($compact.Length -ge $installer.Length) { throw 'Compact installer includes runtime' }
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

$env:BJ_TEST_RUNTIME = "$destination-data"
Invoke-CheckedProgram $installer.FullName "/S /D=$destination"
try {
    foreach ($file in @('blackjack-advisor.exe','bridge/runtime/node.exe','bridge/runtime/chromium/chrome.exe','bridge/auto-stop.exe','bridge/bridge/main.js')) {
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
    $staging = Join-Path $env:RUNNER_TEMP ("bj-update-" + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $staging | Out-Null
    $helper = Join-Path $staging 'installer.mjs'
    Copy-Item 'scripts/windows-update.mjs' $helper
    node -e 'const fs = require("node:fs"); const [file, helper, dest, data] = process.argv.slice(1); require("node:child_process").execFileSync(process.execPath, [helper, dest, data, "99999999", String(fs.statSync(file).size)], {stdio:[fs.openSync(file,"r"), "inherit","inherit"]});' $compact.FullName $helper $destination $env:BJ_TEST_RUNTIME
    if ($LASTEXITCODE -ne 0) { throw 'Update helper failed.' }
    Invoke-CheckedProgram (Join-Path $destination 'blackjack-advisor.exe') '--self-test'
} finally {
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $env:BJ_TEST_RUNTIME
    Remove-Item Env:BJ_TEST_RUNTIME
    Invoke-CheckedProgram (Join-Path $destination 'uninstall.exe') '/S'
}
$application = Join-Path $destination 'blackjack-advisor.exe'
$deadline = (Get-Date).AddSeconds(30)
while ((Test-Path -LiteralPath $application) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 250 }
if (Test-Path -LiteralPath $application) { throw 'Uninstall failed' }
New-Item -ItemType Directory -Force artifacts | Out-Null
Copy-Item 'desktop/target/release/updates/*.exe' -Destination artifacts
