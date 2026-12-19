#requires -Version 5.1
. "$PSScriptRoot\racelab-local.ps1"

function Show-RaceLabSettings {
    Write-Host "Kestrel $url | Development | CreateDiagnostics 2000 ms"
    Write-Host "PostgreSQL $database (127.0.0.1:55440) | Storage $storage"
    Write-Host "Logs $root\api.log and $root\error.log"
}

$running = Get-RaceLabProcess
if ($running) {
    Invoke-WebRequest "$url/health" -UseBasicParsing -TimeoutSec 5 | Out-Null
    Write-Host "Already running (PID $($running.Id))."
    Show-RaceLabSettings
    return
}
if (Get-NetTCPConnection -LocalPort 5299 -State Listen -ErrorAction SilentlyContinue) {
    throw 'Port 5299 is in use by another process. Nothing was stopped.'
}
Get-Command docker,dotnet -ErrorAction Stop | Out-Null
docker info --format '{{.ServerVersion}}' | Out-Null
if ($LASTEXITCODE) { throw 'Start Docker Desktop with Linux containers.' }
if (!(dotnet --list-runtimes | Select-String '^Microsoft.AspNetCore.App 9\.')) {
    throw 'Install the .NET 9 ASP.NET Core runtime and a compatible SDK.'
}
dotnet build "$api\MathArchive.Api.csproj" -p:OutputPath=bin/RaceLab/ --nologo
if ($LASTEXITCODE) { throw 'Diagnostic API build failed.' }
New-Item -ItemType Directory -Path $storage -Force | Out-Null

# Windows DPAPI protects local credentials for the current Windows user.
function Get-LocalCredential($name) {
    $file = Join-Path $root "$name.xml"
    if (!(Test-Path $file)) {
        if (Test-Path $databaseFile) { throw "Missing $file. Restore the local credential." }
        $secret = ConvertTo-SecureString ([guid]::NewGuid().ToString('N')) -AsPlainText -Force
        [pscredential]::new($name, $secret) | Export-Clixml $file
    }
    return Import-Clixml $file
}
$admin = Get-LocalCredential 'admin'
$dbPassword = (Get-LocalCredential 'postgres').GetNetworkCredential().Password
if (!(Test-Path $databaseFile)) {
    $previous = $env:POSTGRES_PASSWORD
    try {
        $env:POSTGRES_PASSWORD = $dbPassword
        $id = docker create --name $container -p 127.0.0.1:55440:5432 -e POSTGRES_PASSWORD -e "POSTGRES_DB=$database" postgres:16
        if ($LASTEXITCODE) { throw 'Could not create dedicated PostgreSQL container.' }
        Set-Content $databaseFile $id -Encoding ascii
    } finally { $env:POSTGRES_PASSWORD = $previous }
}
$id = Get-RaceLabDatabaseId
docker start $id | Out-Null
if ($LASTEXITCODE) { throw 'Cannot start diagnostic PostgreSQL. Check port 55440.' }
for ($i = 0; $i -lt 60; $i++) {
    docker exec $id pg_isready -h 127.0.0.1 -U postgres -d $database | Out-Null
    if (!$LASTEXITCODE) { break }
    Start-Sleep -Milliseconds 500
}
if ($LASTEXITCODE) { throw 'Diagnostic PostgreSQL did not become ready.' }

# Same PBKDF2 format as AdminPasswordHasher. Keep the password off the command line.
$salt = [guid]::NewGuid().ToByteArray()
$derive = [Security.Cryptography.Rfc2898DeriveBytes]::new($admin.GetNetworkCredential().Password, $salt, 100000, [Security.Cryptography.HashAlgorithmName]::SHA256)
$hash = 'PBKDF2-SHA256$100000$' + [Convert]::ToBase64String($salt) + '$' + [Convert]::ToBase64String($derive.GetBytes(32))
$derive.Dispose()
$settings = @{
    PORT = $null
    DOTNET_ENVIRONMENT = 'Development'
    ASPNETCORE_ENVIRONMENT = 'Development'
    ASPNETCORE_URLS = $url
    CreateDiagnostics__Enabled = 'true'
    CreateDiagnostics__PauseMs = '2000'
    Database__ApplyMigrationsOnStartup = 'true'
    DevelopmentSeed__ReconcileMetadata = 'true'
    ConnectionStrings__DefaultConnection = "Host=127.0.0.1;Port=55440;Database=$database;Username=postgres;Password=$dbPassword"
    FileStorage__RootPath = $storage
    Admin__Username = $admin.UserName
    Admin__PasswordHash = $hash
    Jwt__SigningKey = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
    OpenAI__ApiKey = ' '
    Logging__LogLevel__Default = 'Information'
    'Logging__LogLevel__MathArchive.Api.CreateDiagnostics' = 'Information'
}
$old = @{}
try {
    foreach ($key in $settings.Keys) {
        $old[$key] = [Environment]::GetEnvironmentVariable($key)
        [Environment]::SetEnvironmentVariable($key, $settings[$key])
    }
    foreach ($file in 'api.log','error.log') {
        if (Test-Path "$root\$file") {
            Rename-Item "$root\$file" "$file.$(Get-Date -Format yyyyMMddHHmmssfff)"
        }
    }
    $server = Start-Process dotnet -ArgumentList "$assembly --urls $url" -WorkingDirectory $api -WindowStyle Hidden -PassThru -RedirectStandardOutput "$root\api.log" -RedirectStandardError "$root\error.log"
} finally {
    foreach ($key in $old.Keys) { [Environment]::SetEnvironmentVariable($key, $old[$key]) }
}
@{ pid = $server.Id; ticks = $server.StartTime.ToUniversalTime().Ticks.ToString() } | ConvertTo-Json | Set-Content $stateFile
Show-RaceLabSettings
for ($i = 0; $i -lt 90 -and !$server.HasExited; $i++) {
    Start-Sleep -Milliseconds 500
    try {
        Invoke-WebRequest "$url/health" -UseBasicParsing -TimeoutSec 2 | Out-Null
        if (Get-NetTCPConnection -LocalPort 5299 -LocalAddress 127.0.0.1 -State Listen -OwningProcess $server.Id -ErrorAction SilentlyContinue) {
            Write-Host "Healthy (PID $($server.Id)). Migrations completed."
            return
        }
    } catch { continue }
}
throw "Startup failed or timed out. Inspect $root\error.log and $root\api.log."
