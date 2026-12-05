# Read-only native queries; failures leave the corresponding fact unknown.
$ErrorActionPreference = 'Stop'
function Fact($name, $value) {
  if ($null -ne $value) {
    $text = ([string]$value -replace '[\t\r\n]', ' ')
    if ($text.Length -gt 1000) { $text = $text.Substring(0, 1000) }
    Write-Output "RFM`tdiag:$name`t$text"
  }
}
Fact identity ([Security.Principal.WindowsIdentity]::GetCurrent().Name)
Fact architecture $env:PROCESSOR_ARCHITECTURE
$ts = (Get-Command tailscale.exe -ErrorAction SilentlyContinue).Source
if (!$ts -and (Test-Path "$env:ProgramFiles\Tailscale\tailscale.exe")) { $ts = "$env:ProgramFiles\Tailscale\tailscale.exe" }
Fact tailscale_cli $ts
if ($ts) {
  Fact tailscale_install windows
  try {
    $prefs = (& $ts debug prefs 2>$null | Out-String | ConvertFrom-Json)
    if ($LASTEXITCODE -eq 0 -and $null -ne $prefs.RunSSH) {
      Fact tailscale_ssh ([string]$prefs.RunSSH).ToLowerInvariant()
      # ForceDaemon is omitted when false; require recognizable successful prefs.
      Fact tailscale_unattended ([string]($prefs.ForceDaemon -eq $true)).ToLowerInvariant()
      Fact tailscale_accept_routes ([string]($prefs.RouteAll -eq $true)).ToLowerInvariant()
      # AutoUpdate.Apply is null until someone chooses.
      $apply = $prefs.AutoUpdate.Apply
      Fact tailscale_auto_update $(if ($null -eq $apply) { 'null' } else { ([string]$apply).ToLowerInvariant() })
    }
  } catch { }
  try {
    $status = (& $ts status --json 2>$null | Out-String | ConvertFrom-Json)
    if ($LASTEXITCODE -eq 0) {
      Fact tailscale_version $status.Version
      Fact tailscale_backend $status.BackendState
    }
  } catch { }
}
try {
  $service = Get-CimInstance Win32_Service -Filter "Name = 'Tailscale'"
  Fact tailscale_startup $service.StartMode
} catch { }
try {
  # The route to this machine's own default gateway shows whether an accepted
  # subnet route has taken over its local network.
  $default = Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1
  if ($default -and $default.NextHop -and $default.NextHop -ne '0.0.0.0') {
    Fact lan_route_interface (Find-NetRoute -RemoteIPAddress $default.NextHop | Select-Object -Last 1).InterfaceAlias
  }
} catch { }
try {
  $time = Get-CimInstance Win32_Service -Filter "Name = 'W32Time'"
  Fact time_service $time.State
  Fact time_startup $time.StartMode
  if ($time.State -eq 'Running') {
    # Reads the local service; contacts no server. The labels are English-only,
    # so on other display languages these facts stay unknown.
    $w32 = (& w32tm.exe /query /status /verbose 2>$null | Out-String)
    if ($LASTEXITCODE -eq 0) {
      if ($w32 -match '(?m)^Leap Indicator:\s*(\d)') { Fact time_leap $Matches[1] }
      if ($w32 -match '(?m)^Source:\s*(.+?)\s*$') { Fact time_source $Matches[1] }
      if ($w32 -match '(?m)^Phase Offset:\s*(\S+)') { Fact time_offset $Matches[1] }
    }
  }
} catch { }
function PowerIndexes($key, $group, $setting) {
  try {
    $output = (& powercfg.exe /QH SCHEME_CURRENT $group $setting 2>$null | Out-String)
    # The final two hex values are AC then DC. Numeric settings also print
    # minimum/maximum/increment values first. Avoid localized label text.
    $indexes = [regex]::Matches($output, '(?m):\s*0x([0-9a-fA-F]+)\s*$')
    if ($LASTEXITCODE -eq 0 -and $indexes.Count -ge 2) {
      Fact "ac_$key" ([Convert]::ToUInt64($indexes[$indexes.Count - 2].Groups[1].Value, 16))
      Fact "battery_$key" ([Convert]::ToUInt64($indexes[$indexes.Count - 1].Groups[1].Value, 16))
    }
  } catch { }
}
PowerIndexes sleep SUB_SLEEP STANDBYIDLE
PowerIndexes displaysleep SUB_VIDEO VIDEOIDLE
PowerIndexes hibernate SUB_SLEEP HIBERNATEIDLE
PowerIndexes lid 4f971e89-eebd-4455-a8de-9e59040e7347 5ca83367-6e45-459f-a27b-476b1d01c936
PowerIndexes standby_network fea3413e-7e05-4911-9a71-700331f1c294 f15576e8-98b7-4186-b944-eafa664402d9
Fact complete 1
