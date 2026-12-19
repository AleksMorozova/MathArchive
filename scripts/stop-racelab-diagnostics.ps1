#requires -Version 5.1
. "$PSScriptRoot\racelab-local.ps1"

$server = Get-RaceLabProcess
if ($server) {
    Stop-Process -InputObject $server -ErrorAction Stop
    $server.WaitForExit()
    Write-Host "Stopped diagnostic API (PID $($server.Id))."
} else {
    Write-Host 'No managed diagnostic API running.'
}
if (Test-Path $databaseFile) {
    $id = Get-RaceLabDatabaseId
    docker stop $id | Out-Null
    if ($LASTEXITCODE) { throw 'Could not stop diagnostic PostgreSQL.' }
    Write-Host 'Diagnostic PostgreSQL stopped. Container, database and files retained.'
}
