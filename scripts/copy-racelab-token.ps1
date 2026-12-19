#requires -Version 5.1
. "$PSScriptRoot\racelab-local.ps1"

$server = Get-RaceLabProcess
if (!$server -or !(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 5299 -State Listen -OwningProcess $server.Id -ErrorAction SilentlyContinue)) {
    throw 'Start the managed diagnostic API before requesting a token.'
}
$admin = Import-Clixml "$root\admin.xml"
$body = @{ username = $admin.UserName; password = $admin.GetNetworkCredential().Password } | ConvertTo-Json
$result = Invoke-RestMethod "$url/api/auth/login" -Method Post -ContentType application/json -Body $body -MaximumRedirection 0
if (!$result.token) { throw 'Diagnostic login failed.' }
Set-Clipboard -Value $result.token
Write-Host 'Local admin JWT copied. Paste into the RaceLab Bearer token field, then clear the clipboard.'
