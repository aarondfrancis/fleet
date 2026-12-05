# Run on Windows. Redirect the worker's fixed installation base into a disposable tree.
$ErrorActionPreference = "Stop"
$scratch = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $scratch | Out-Null
try {
    $base = Join-Path $scratch 'gh-runners'
    $worker = Join-Path $scratch 'worker.ps1'
    (Get-Content -Raw -LiteralPath "$PSScriptRoot/../crates/fleet/scripts/worker-install.ps1").Replace('C:\gh-runners', $base) |
        Set-Content -LiteralPath $worker
    $env:RF_ROOT = Join-Path $base 'runner-02'
    [IO.Directory]::CreateDirectory("$env:RF_ROOT.fleet-installing") | Out-Null
    $env:RF_NAME = 'runner-02'
    $env:RF_ORG_URL = 'https://example.invalid/acme'
    $env:RF_RUNNER_GROUP = 'group'
    $env:RF_LABELS = 'test'
    $env:RF_TOKEN = 'fake'
    $env:RF_ASSET_NAME = 'runner.zip'
    $env:RF_ASSET_URL = 'https://github.com/actions/runner/releases/download/test/runner.zip'
    $env:RF_SERVICE_MODE = 'windows-service'
    $env:RF_SERVICE_ACCOUNT = $null
    $env:RF_CHECKSUM = $null
    function Invoke-WebRequest($Uri, $OutFile) { Set-Content -LiteralPath $OutFile -Value 'fake' }
    function Expand-Archive($LiteralPath, $DestinationPath) {
        Set-Content -LiteralPath (Join-Path $DestinationPath 'partial') -Value 'fixture'
        if ($phase -eq 'replace') {
            Move-Item -LiteralPath $DestinationPath -Destination "$DestinationPath.moved"
            [IO.Directory]::CreateDirectory($DestinationPath) | Out-Null
            Set-Content -LiteralPath (Join-Path $DestinationPath 'sentinel') -Value 'keep'
            throw 'fake replacement'
        }
        if ($phase -eq 'unpack') { throw 'fake unpack failure' }
        $command = if ($phase -eq 'register') { '@exit /b 1' } else { '@echo {"agentName":"runner-02"} > .runner' }
        Set-Content -LiteralPath (Join-Path $DestinationPath 'config.cmd') -Value $command -Encoding Ascii
    }
    function Get-CimInstance {
        $env:RF_TOKEN = 'fake'
        # The claim remains held after .runner appears, through service finalization.
        try {
            & $worker
            throw 'overlapping install was accepted'
        } catch [IO.IOException] {
            throw 'fake service failure'
        }
    }
    foreach ($phase in @('unpack', 'register', 'replace', 'service')) {
        $expected = @{ unpack='fake unpack failure'; register='config.cmd failed'; replace='fake replacement'; service='fake service failure' }
        try {
            & $worker
            throw 'unexpected success'
        } catch {
            if (-not $_.Exception.Message.Contains($expected[$phase])) { throw }
        }
        if ($phase -eq 'replace') {
            $sentinel = Join-Path $env:RF_ROOT 'sentinel'
            if ((Get-Content -LiteralPath $sentinel) -ne 'keep') { throw 'Replacement directory lost' }
            Remove-Item -LiteralPath $sentinel
            Remove-Item -LiteralPath $env:RF_ROOT
        }
        if ($phase -ne 'service' -and (Test-Path -LiteralPath $env:RF_ROOT)) { throw "Partial install survived $phase" }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $env:RF_ROOT '.runner'))) { throw 'Configured runner lost' }
} finally {
    Remove-Item -Recurse -Force -LiteralPath $scratch
}
