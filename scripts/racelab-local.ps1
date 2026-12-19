# Shared Windows-only paths and ownership checks for the two launch scripts.
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'MathArchive\RaceLab-5299'
$storage = Join-Path $root 'documents'
$stateFile = Join-Path $root 'server.json'
$databaseFile = Join-Path $root 'postgres.id'
$database = 'matharchive_racelab'
$container = 'matharchive-racelab-pg-55440'
$url = 'http://127.0.0.1:5299'
$api = Join-Path $PSScriptRoot '..\backend\src\MathArchive.Api'
$assembly = 'bin\RaceLab\MathArchive.Api.dll'

function Get-RaceLabProcess {
    if (!(Test-Path $stateFile)) { return }
    $state = Get-Content -Raw $stateFile | ConvertFrom-Json
    $process = Get-Process -Id $state.pid -ErrorAction SilentlyContinue
    if (!$process -or $process.StartTime.ToUniversalTime().Ticks.ToString() -ne $state.ticks) { return }
    $info = Get-CimInstance Win32_Process -Filter "ProcessId = $($process.Id)"
    if ($process.ProcessName -ne 'dotnet' -or !$info.CommandLine.EndsWith("$assembly --urls $url")) {
        throw 'Diagnostic process identity could not be verified. No process stopped.'
    }
    return $process
}

function Get-RaceLabDatabaseId {
    $id = (Get-Content -Raw $databaseFile).Trim()
    if ($id -notmatch '^[a-f0-9]{64}$') { throw 'Invalid diagnostic database identifier.' }
    $name = docker inspect --type container --format '{{.Name}} {{.HostConfig.AutoRemove}}' $id
    if ($LASTEXITCODE -ne 0 -or $name -ne "/$container false") {
        throw 'Persistent diagnostic container missing or changed. Check Docker and postgres.id.'
    }
    return $id
}
