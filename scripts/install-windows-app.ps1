<#
.SYNOPSIS
  Native Windows 10/11 installer for OpenMechanic (PowerShell 5.1 & PowerShell 7+).

.DESCRIPTION
  Mirrors scripts/setup-mac.sh + scripts/install-mac-app.sh for Windows:
  1. Verifies PostgreSQL 17, Node.js >= 22, and pnpm >= 10 (with install guidance).
  2. Ensures PostgreSQL 17 is running and the 'openmechanic' database exists.
  3. Generates .env with fresh 32-byte SESSION_SECRET and ENCRYPTION_MASTER_KEY if missing.
  4. Runs pnpm install, database migrations, Genuine Motors demo seed (if empty), and pnpm build.
  5. Writes %LOCALAPPDATA%\OpenMechanic\start-openmechanic.cmd + open-openmechanic.cmd.
  6. Registers Windows Scheduled Task 'OpenMechanicServer' (API :4100 + Web :3100) and starts it.
  7. Creates Desktop and Start Menu shortcuts ('OpenMechanic.lnk') launching Edge/Chrome --app mode.

.PARAMETER PgHost
  PostgreSQL host (default: 127.0.0.1).

.PARAMETER PgPort
  PostgreSQL port (default: 5432).

.PARAMETER PgUser
  PostgreSQL superuser/migrator user for initial DB creation/migrations (default: postgres if PGUSER unset).

.PARAMETER SkipBuild
  Skip 'pnpm install' and 'pnpm build' (useful when re-registering task/shortcuts).

.PARAMETER NoLaunch
  Install and start the server without opening the browser window at the end.

.PARAMETER CleanInstall
  Skip the demo database seed so first launch lands cleanly on the /setup wizard.
#>
[CmdletBinding()]
param(
    [string]$PgHost = '127.0.0.1',
    [int]$PgPort = 5432,
    [string]$PgUser = $(if ($env:PGUSER) { $env:PGUSER } else { 'postgres' }),
    [switch]$SkipBuild,
    [switch]$NoLaunch,
    [switch]$CleanInstall
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Write-Step {
    param([string]$Message)
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Write-Warn {
    param([string]$Message)
    Write-Host "WARN: $Message" -ForegroundColor Yellow
}

function New-RandomHex32 {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
    } finally {
        $rng.Dispose()
    }
    return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Resolve-ToolPath {
    param(
        [string]$CommandName,
        [string[]]$CandidatePaths
    )
    $cmd = Get-Command $CommandName -ErrorAction SilentlyContinue
    if ($cmd) {
        return $cmd.Source
    }
    foreach ($candidate in $CandidatePaths) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) {
            return $candidate
        }
    }
    return $null
}

function Convert-PngToIco {
    param(
        [string]$PngPath,
        [string]$IcoPath
    )
    if (-not (Test-Path -LiteralPath $PngPath)) {
        return $false
    }
    $pngBytes = [System.IO.File]::ReadAllBytes($PngPath)
    # Windows Vista+ natively supports PNG-encoded entries inside .ico containers.
    # ICONDIR (6 bytes) + ICONDIRENTRY (16 bytes) + raw PNG bytes
    $ms = New-Object System.IO.MemoryStream
    $bw = New-Object System.IO.BinaryWriter($ms)
    try {
        $bw.Write([UInt16]0)      # Reserved
        $bw.Write([UInt16]1)      # Type: 1 = Icon
        $bw.Write([UInt16]1)      # Image count: 1
        $bw.Write([byte]0)        # Width (0 = 256px+)
        $bw.Write([byte]0)        # Height (0 = 256px+)
        $bw.Write([byte]0)        # Color count
        $bw.Write([byte]0)        # Reserved
        $bw.Write([UInt16]1)      # Color planes
        $bw.Write([UInt16]32)     # Bits per pixel
        $bw.Write([UInt32]$pngBytes.Length)
        $bw.Write([UInt32]22)     # Offset to image data (6 + 16)
        $bw.Write($pngBytes)
        $bw.Flush()
        [System.IO.File]::WriteAllBytes($IcoPath, $ms.ToArray())
        return $true
    } finally {
        $bw.Dispose()
        $ms.Dispose()
    }
}

function Import-DotEnvFile {
    param([string]$EnvPath)
    if (-not (Test-Path -LiteralPath $EnvPath)) {
        return
    }
    foreach ($rawLine in (Get-Content -LiteralPath $EnvPath -Encoding UTF8)) {
        $line = $rawLine.Trim()
        if ([string]::IsNullOrWhiteSpace($line) -or $line.StartsWith('#')) {
            continue
        }
        $eqIdx = $line.IndexOf('=')
        if ($eqIdx -lt 1) {
            continue
        }
        $key = $line.Substring(0, $eqIdx).Trim()
        $val = $line.Substring($eqIdx + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
            if ($val.Length -ge 2) {
                $val = $val.Substring(1, $val.Length - 2)
            }
        }
        [System.Environment]::SetEnvironmentVariable($key, $val, 'Process')
    }
}

$RootDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $RootDir

Write-Step 'Checking prerequisites (Node.js 22+, pnpm, PostgreSQL 17)...'

# 1. Check Node.js >= 22
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Host ''
    Write-Host 'Node.js >= 22 was not found on PATH.' -ForegroundColor Red
    Write-Host 'Install Node.js 22 LTS via winget:'
    Write-Host '  winget install OpenJS.NodeJS.LTS'
    Write-Host 'Then open a new PowerShell window and re-run this script.'
    exit 1
}
$nodeVersionRaw = (& node -v).Trim()
if ($nodeVersionRaw -match '^v?(\d+)\.') {
    $nodeMajor = [int]$Matches[1]
    if ($nodeMajor -lt 22) {
        Write-Host "Node.js $nodeVersionRaw found, but >= 22.0.0 is required." -ForegroundColor Red
        Write-Host 'Upgrade via: winget upgrade OpenJS.NodeJS.LTS'
        exit 1
    }
} else {
    Write-Warn "Unable to parse Node.js version '$nodeVersionRaw'; continuing."
}
Write-Host "  Node.js: $nodeVersionRaw"

# 2. Check pnpm >= 10
$pnpmCmd = Get-Command pnpm -ErrorAction SilentlyContinue
if (-not $pnpmCmd) {
    Write-Host ''
    Write-Host 'pnpm was not found on PATH.' -ForegroundColor Red
    Write-Host 'Enable pnpm via Corepack or npm:'
    Write-Host '  corepack enable pnpm'
    Write-Host '  # or: npm install -g pnpm@latest'
    exit 1
}
$pnpmVersionRaw = (& pnpm -v).Trim()
if ($pnpmVersionRaw -match '^(\d+)\.') {
    $pnpmMajor = [int]$Matches[1]
    if ($pnpmMajor -lt 10) {
        Write-Host "pnpm $pnpmVersionRaw found, but >= 10.0.0 is required." -ForegroundColor Red
        Write-Host 'Upgrade via: corepack use pnpm@12.23.0  (or: npm install -g pnpm@latest)'
        exit 1
    }
}
Write-Host "  pnpm:    $pnpmVersionRaw"

# 3. Check PostgreSQL 17 binaries & service
$pgCandidateBins = @(
    'C:\Program Files\PostgreSQL\17\bin',
    'C:\Program Files\PostgreSQL\18\bin',
    (Join-Path $env:LOCALAPPDATA 'Programs\PostgreSQL\17\bin')
)
$pgIsReady = Resolve-ToolPath -CommandName 'pg_isready.exe' -CandidatePaths ($pgCandidateBins | ForEach-Object { Join-Path $_ 'pg_isready.exe' })
$psqlExe = Resolve-ToolPath -CommandName 'psql.exe' -CandidatePaths ($pgCandidateBins | ForEach-Object { Join-Path $_ 'psql.exe' })
$createdbExe = Resolve-ToolPath -CommandName 'createdb.exe' -CandidatePaths ($pgCandidateBins | ForEach-Object { Join-Path $_ 'createdb.exe' })

if (-not $pgIsReady -or -not $psqlExe -or -not $createdbExe) {
    Write-Host ''
    Write-Host 'PostgreSQL 17 CLI tools (pg_isready, psql, createdb) were not found.' -ForegroundColor Red
    Write-Host 'Install PostgreSQL 17 via winget:'
    Write-Host '  winget install PostgreSQL.PostgreSQL.17'
    Write-Host 'Or add C:\Program Files\PostgreSQL\17\bin to your PATH and re-run.'
    exit 1
}
$pgBinDir = Split-Path -Parent $psqlExe
if ($env:PATH -notlike "*$pgBinDir*") {
    $env:PATH = "$pgBinDir;$env:PATH"
}
Write-Host "  PostgreSQL bin: $pgBinDir"

# Start PostgreSQL Windows service if installed and stopped
$pgService = Get-Service -Name 'postgresql*17*' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $pgService) {
    $pgService = Get-Service -Name 'postgresql*' -ErrorAction SilentlyContinue | Select-Object -First 1
}
if ($pgService -and $pgService.Status -ne 'Running') {
    Write-Step "Starting Windows service $($pgService.Name)..."
    try {
        Start-Service -Name $pgService.Name
    } catch {
        Write-Warn "Could not start $($pgService.Name) automatically (may require elevated PowerShell): $($_.Exception.Message)"
    }
}

Write-Step "Waiting for PostgreSQL on ${PgHost}:${PgPort}..."
$pgReady = $false
for ($i = 0; $i -lt 15; $i++) {
    & $pgIsReady -h $PgHost -p $PgPort *> $null
    if ($LASTEXITCODE -eq 0) {
        $pgReady = $true
        break
    }
    Start-Sleep -Seconds 1
}
if (-not $pgReady) {
    Write-Host "PostgreSQL is not accepting connections on ${PgHost}:${PgPort}." -ForegroundColor Red
    Write-Host 'Ensure the PostgreSQL 17 service is running (services.msc -> postgresql-x64-17).'
    exit 1
}

Write-Step "Ensuring 'openmechanic' database exists..."
$dbExists = (& $psqlExe -h $PgHost -p $PgPort -U $PgUser -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = 'openmechanic'" 2>$null)
if ($LASTEXITCODE -ne 0) {
    Write-Host ''
    Write-Host "Unable to connect to PostgreSQL as user '$PgUser'." -ForegroundColor Red
    Write-Host 'If your PostgreSQL superuser requires a password or uses a different username, set:'
    Write-Host '  $env:PGUSER = "postgres"'
    Write-Host '  $env:PGPASSWORD = "<your-postgres-password>"'
    Write-Host 'and re-run scripts\install-windows-app.ps1.'
    exit 1
}
if (($dbExists | Out-String).Trim() -ne '1') {
    & $createdbExe -h $PgHost -p $PgPort -U $PgUser openmechanic
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to create PostgreSQL database 'openmechanic'."
    }
}

$MediaDir = Join-Path $RootDir '.data\media'
if (-not (Test-Path -LiteralPath $MediaDir)) {
    New-Item -ItemType Directory -Path $MediaDir -Force | Out-Null
}

$EnvFile = Join-Path $RootDir '.env'
if (-not (Test-Path -LiteralPath $EnvFile)) {
    Write-Step 'Generating .env with fresh local secrets...'
    $sessionSecret = New-RandomHex32
    $masterKey = New-RandomHex32

    $migrationUserPart = if ($env:PGPASSWORD) {
        "${PgUser}:$($env:PGPASSWORD)@"
    } elseif ($PgUser) {
        "${PgUser}@"
    } else {
        ''
    }
    $migrationDbUrl = "postgresql://${migrationUserPart}${PgHost}:${PgPort}/openmechanic"
    $mediaDirEscaped = $MediaDir
    $demoLoginFlag = if ($CleanInstall) { 'false' } else { 'true' }

    $envContent = @"
NODE_ENV=production
PORT=4100
HOST=127.0.0.1
APP_ORIGIN=http://localhost:3100
CORS_ORIGINS=http://localhost:3100,http://127.0.0.1:3100
API_INTERNAL_URL=http://127.0.0.1:4100
DATABASE_URL=postgresql://om_app:om_app_local_dev@${PgHost}:${PgPort}/openmechanic
PORTAL_DATABASE_URL=postgresql://om_portal:om_portal_local_dev@${PgHost}:${PgPort}/openmechanic
MIGRATION_DATABASE_URL=${migrationDbUrl}
MEDIA_STORAGE_DIR=${mediaDirEscaped}
ENABLE_DEMO_LOGIN=${demoLoginFlag}
DEMO_PASSWORD=demo1234
SESSION_SECRET=${sessionSecret}
ENCRYPTION_MASTER_KEY=${masterKey}
"@
    [System.IO.File]::WriteAllText($EnvFile, $envContent + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
}

Import-DotEnvFile -EnvPath $EnvFile

if (-not $SkipBuild) {
    Write-Step 'Installing workspace dependencies...'
    & pnpm install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) {
        Write-Warn 'Frozen lockfile install failed; retrying with pnpm install...'
        & pnpm install
        if ($LASTEXITCODE -ne 0) {
            throw 'pnpm install failed.'
        }
    }
}

Write-Step 'Running PostgreSQL migrations...'
& pnpm --filter @openmechanic/db exec tsx src/migrate.ts
if ($LASTEXITCODE -ne 0) {
    throw 'Database migration failed. Check MIGRATION_DATABASE_URL in .env.'
}

if ($CleanInstall) {
    Write-Step 'Clean install (-CleanInstall): skipping demo seed — open http://localhost:3100/setup on first launch.'
} else {
    Write-Step 'Checking demo database seed status...'
    $seedScript = @'
(async () => {
  const { createDbPool, seedTwoShops, seedGenuineMotorsDemoExtras } = await import('./packages/db/src/index.ts');
  const dbUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  const pool = createDbPool(dbUrl);
  try {
    const res = await pool.query('SELECT count(*)::int AS cnt FROM organizations');
    if ((res.rows[0]?.cnt ?? 0) === 0) {
      const seeded = await seedTwoShops(pool);
      await seedGenuineMotorsDemoExtras(pool, seeded);
      console.log('Seeded demo shop. Portal URL: http://localhost:3100/approve/' + seeded.rawApprovalTokenA);
    } else {
      const shops = await pool.query('SELECT count(*)::int AS cnt FROM shops');
      console.log('Database already seeded (' + (shops.rows[0]?.cnt ?? 0) + ' shops).');
    }
  } finally {
    await pool.end();
  }
})().catch((err) => { console.error(err); process.exit(1); });
'@
    & pnpm exec tsx -e $seedScript
    if ($LASTEXITCODE -ne 0) {
        throw 'Database seed check failed.'
    }
}

if (-not $SkipBuild) {
    Write-Step 'Building OpenMechanic production bundles (pnpm build)...'
    & pnpm build
    if ($LASTEXITCODE -ne 0) {
        throw 'pnpm build failed.'
    }
}

# Create %LOCALAPPDATA%\OpenMechanic scripts & icon
$AppDataDir = Join-Path $env:LOCALAPPDATA 'OpenMechanic'
$LogDir = Join-Path $AppDataDir 'logs'
$BrowserProfileDir = Join-Path $AppDataDir 'browser-profile'
New-Item -ItemType Directory -Path $AppDataDir -Force | Out-Null
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
New-Item -ItemType Directory -Path $BrowserProfileDir -Force | Out-Null

$IconSrc = Join-Path $RootDir 'apps\web\public\icons\icon-512.png'
$IconIco = Join-Path $AppDataDir 'OpenMechanic.ico'
$hasIco = Convert-PngToIco -PngPath $IconSrc -IcoPath $IconIco

# PowerShell runner that loads .env, ensures PostgreSQL is ready, and supervises API (:4100) + Web (:3100)
$RunnerPs1 = Join-Path $AppDataDir 'run-server.ps1'
$RunnerContent = @"
`$ErrorActionPreference = 'Stop'
`$RootDir = '$($RootDir.Replace("'", "''"))'
`$LogDir = '$($LogDir.Replace("'", "''"))'
`$PgBinDir = '$($pgBinDir.Replace("'", "''"))'

if (`$env:PATH -notlike "*`$PgBinDir*") {
    `$env:PATH = "`$PgBinDir;`$env:PATH"
}

Set-Location -LiteralPath `$RootDir

`$envFile = Join-Path `$RootDir '.env'
if (Test-Path -LiteralPath `$envFile) {
    foreach (`$rawLine in (Get-Content -LiteralPath `$envFile -Encoding UTF8)) {
        `$line = `$rawLine.Trim()
        if ([string]::IsNullOrWhiteSpace(`$line) -or `$line.StartsWith('#')) { continue }
        `$eq = `$line.IndexOf('=')
        if (`$eq -lt 1) { continue }
        `$k = `$line.Substring(0, `$eq).Trim()
        `$v = `$line.Substring(`$eq + 1).Trim()
        [System.Environment]::SetEnvironmentVariable(`$k, `$v, 'Process')
    }
}

`$pgSvc = Get-Service -Name 'postgresql*17*' -ErrorAction SilentlyContinue | Select-Object -First 1
if (`$pgSvc -and `$pgSvc.Status -ne 'Running') {
    try { Start-Service -Name `$pgSvc.Name } catch {}
}

`$apiOut = Join-Path `$LogDir 'api.out.log'
`$apiErr = Join-Path `$LogDir 'api.err.log'
`$webOut = Join-Path `$LogDir 'web.out.log'
`$webErr = Join-Path `$LogDir 'web.err.log'

`$pnpmCmd = Get-Command pnpm.cmd -ErrorAction SilentlyContinue
if (-not `$pnpmCmd) { `$pnpmCmd = Get-Command pnpm -ErrorAction Stop }
`$pnpmExe = `$pnpmCmd.Source

`$apiProc = Start-Process -FilePath `$pnpmExe -ArgumentList '--filter', '@openmechanic/api', 'start' -WorkingDirectory `$RootDir -WindowStyle Hidden -RedirectStandardOutput `$apiOut -RedirectStandardError `$apiErr -PassThru
`$webProc = Start-Process -FilePath `$pnpmExe -ArgumentList '--filter', '@openmechanic/web', 'start' -WorkingDirectory `$RootDir -WindowStyle Hidden -RedirectStandardOutput `$webOut -RedirectStandardError `$webErr -PassThru

try {
    while (-not `$apiProc.HasExited -and -not `$webProc.HasExited) {
        Start-Sleep -Seconds 2
    }
} finally {
    if (`$apiProc -and -not `$apiProc.HasExited) { try { Stop-Process -Id `$apiProc.Id -Force } catch {} }
    if (`$webProc -and -not `$webProc.HasExited) { try { Stop-Process -Id `$webProc.Id -Force } catch {} }
}
"@
[System.IO.File]::WriteAllText($RunnerPs1, $RunnerContent, (New-Object System.Text.UTF8Encoding($false)))

$StartCmd = Join-Path $AppDataDir 'start-openmechanic.cmd'
$StartCmdContent = @"
@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%LOCALAPPDATA%\OpenMechanic\run-server.ps1"
"@
[System.IO.File]::WriteAllText($StartCmd, $StartCmdContent, [System.Text.Encoding]::ASCII)

# App launcher script used by Desktop / Start Menu shortcuts
$LaunchAppPs1 = Join-Path $AppDataDir 'open-app.ps1'
$LaunchAppContent = @"
`$ErrorActionPreference = 'SilentlyContinue'
`$healthUrl = 'http://127.0.0.1:3100/api/v1/health'
`$appUrl = 'http://localhost:3100'
`$profileDir = '$($BrowserProfileDir.Replace("'", "''"))'
`$startCmd = '$($StartCmd.Replace("'", "''"))'

function Test-ServerHealthy {
    try {
        `$resp = Invoke-WebRequest -Uri `$healthUrl -TimeoutSec 2 -UseBasicParsing
        return (`$resp.StatusCode -ge 200 -and `$resp.StatusCode -lt 400)
    } catch {
        return `$false
    }
}

if (-not (Test-ServerHealthy)) {
    `$task = Get-ScheduledTask -TaskName 'OpenMechanicServer' -ErrorAction SilentlyContinue
    if (`$task) {
        Start-ScheduledTask -TaskName 'OpenMechanicServer' -ErrorAction SilentlyContinue
    } else {
        Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "`"`$startCmd`"" -WindowStyle Hidden
    }
    for (`$i = 0; `$i -lt 30; `$i++) {
        if (Test-ServerHealthy) { break }
        Start-Sleep -Milliseconds 500
    }
}

`$browserCandidates = @(
    "`${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "`$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "`$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "`${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "`$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
`$browser = `$browserCandidates | Where-Object { `$_ -and (Test-Path -LiteralPath `$_) } | Select-Object -First 1

if (`$browser) {
    Start-Process -FilePath `$browser -ArgumentList "--app=`$appUrl", "--user-data-dir=```"`$profileDir```""
} else {
    Start-Process `$appUrl
}
"@
[System.IO.File]::WriteAllText($LaunchAppPs1, $LaunchAppContent, (New-Object System.Text.UTF8Encoding($false)))

Write-Step 'Installing Windows Scheduled Task (OpenMechanicServer)...'
$taskName = 'OpenMechanicServer'
$existingTask = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existingTask) {
    try { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue } catch {}
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
}

$taskRegistered = $false
try {
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$RunnerPs1`"" -WorkingDirectory $RootDir
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Days 0) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'OpenMechanic Local API (:4100) and Web PWA (:3100) Server' -Force | Out-Null
    $taskRegistered = $true
} catch {
    Write-Warn "Register-ScheduledTask failed ($($_.Exception.Message)); falling back to start-openmechanic.cmd."
}

Write-Step 'Creating Desktop and Start Menu shortcuts (OpenMechanic.lnk)...'
$desktopDir = [Environment]::GetFolderPath('Desktop')
$startMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
if (-not (Test-Path -LiteralPath $startMenuDir)) {
    New-Item -ItemType Directory -Path $startMenuDir -Force | Out-Null
}

$shortcutTargets = @(
    (Join-Path $desktopDir 'OpenMechanic.lnk'),
    (Join-Path $startMenuDir 'OpenMechanic.lnk')
)

$wshShell = New-Object -ComObject WScript.Shell
try {
    foreach ($lnkPath in $shortcutTargets) {
        $shortcut = $wshShell.CreateShortcut($lnkPath)
        $shortcut.TargetPath = 'powershell.exe'
        $shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$LaunchAppPs1`""
        $shortcut.WorkingDirectory = $RootDir
        $shortcut.Description = 'Launch OpenMechanic Shop Management System'
        $shortcut.WindowStyle = 7 # Minimized / hidden console flash
        if ($hasIco -and (Test-Path -LiteralPath $IconIco)) {
            $shortcut.IconLocation = "$IconIco,0"
        }
        $shortcut.Save()
    }
} finally {
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($wshShell)
}

Write-Step 'Starting OpenMechanic server and verifying health...'
if ($taskRegistered) {
    Start-ScheduledTask -TaskName $taskName
} else {
    Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "`"$StartCmd`"" -WindowStyle Hidden
}

$healthy = $false
for ($i = 0; $i -lt 40; $i++) {
    try {
        $resp = Invoke-WebRequest -Uri 'http://127.0.0.1:3100/api/v1/health' -TimeoutSec 2 -UseBasicParsing
        if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 400) {
            $healthy = $true
            break
        }
    } catch {
        # Wait for Next.js + Fastify startup
    }
    Start-Sleep -Milliseconds 500
}

Write-Host ''
Write-Host '============================================================' -ForegroundColor Green
Write-Host '  OpenMechanic V1.8 (v0.8.0) installed on Windows!' -ForegroundColor Green
Write-Host '============================================================' -ForegroundColor Green
Write-Host "  Web App (PWA):     http://localhost:3100"
Write-Host "  API Server:        http://127.0.0.1:4100"
Write-Host "  Scheduled Task:    $taskName ($(if ($taskRegistered) { 'Registered' } else { 'Fallback cmd' }))"
Write-Host "  Starter Script:    $StartCmd"
Write-Host "  Logs Directory:    $LogDir"
Write-Host "  Desktop Shortcut:  $(Join-Path $desktopDir 'OpenMechanic.lnk')"
Write-Host "  Start Menu:        $(Join-Path $startMenuDir 'OpenMechanic.lnk')"
Write-Host "  Health Check:      $(if ($healthy) { 'PASS (http://127.0.0.1:3100/api/v1/health)' } else { 'STARTING (check logs in %LOCALAPPDATA%\OpenMechanic\logs)' })"
Write-Host ''
if ($CleanInstall) {
    Write-Host '  First-Run Setup Wizard:'
    Write-Host '    Open http://localhost:3100/setup to create your shop and Owner account.'
} else {
    Write-Host '  Demo Logins (if seeded):'
    Write-Host '    Service Advisor: advisor@shopa.local / demo1234'
    Write-Host '    Technician Bay:  tech@shopa.local    / demo1234'
}
Write-Host ''
Write-Host '  To uninstall later (preserves PostgreSQL data by default):'
Write-Host '    powershell -ExecutionPolicy Bypass -File scripts\uninstall-windows-app.ps1'
Write-Host '============================================================' -ForegroundColor Green

if (-not $NoLaunch) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File $LaunchAppPs1
}
