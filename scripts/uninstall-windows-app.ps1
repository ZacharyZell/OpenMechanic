<#
.SYNOPSIS
  Cleanly uninstalls OpenMechanic Windows Scheduled Task, background processes, and shortcuts.

.DESCRIPTION
  Stops running OpenMechanic API (:4100) and Web (:3100) processes, removes the
  'OpenMechanicServer' Windows Scheduled Task, removes Desktop & Start Menu shortcuts,
  and deletes %LOCALAPPDATA%\OpenMechanic launcher scripts.

  By default, PostgreSQL databases ('openmechanic') and shop media (.data\media) are PRESERVED.
  Pass -PurgeData to also drop the PostgreSQL 'openmechanic' database and delete local media/profiles.

.PARAMETER PurgeData
  Also drop the 'openmechanic' PostgreSQL database and delete .data\media and browser profiles.

.PARAMETER PgHost
  PostgreSQL host when -PurgeData is passed (default: 127.0.0.1).

.PARAMETER PgPort
  PostgreSQL port when -PurgeData is passed (default: 5432).

.PARAMETER PgUser
  PostgreSQL superuser when -PurgeData is passed (default: postgres if PGUSER unset).
#>
[CmdletBinding()]
param(
    [switch]$PurgeData,
    [string]$PgHost = '127.0.0.1',
    [int]$PgPort = 5432,
    [string]$PgUser = $(if ($env:PGUSER) { $env:PGUSER } else { 'postgres' })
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

$RootDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$AppDataDir = Join-Path $env:LOCALAPPDATA 'OpenMechanic'
$TaskName = 'OpenMechanicServer'

# 1. Stop and unregister Scheduled Task
Write-Step "Stopping and removing Scheduled Task '$TaskName'..."
$existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existingTask) {
    try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch {}
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "  Removed Scheduled Task '$TaskName'."
} else {
    Write-Host "  Scheduled Task '$TaskName' not present."
}

# 2. Stop OpenMechanic API (:4100) and Web (:3100) processes
Write-Step 'Stopping OpenMechanic server processes...'
$stoppedPids = New-Object System.Collections.Generic.HashSet[int]

# Stop processes listening on 3100 / 4100 if owned by node/OpenMechanic
if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
    foreach ($port in @(3100, 4100)) {
        $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
        foreach ($conn in $conns) {
            if ($conn.OwningProcess -and $conn.OwningProcess -gt 0 -and -not $stoppedPids.Contains($conn.OwningProcess)) {
                $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
                if ($proc -and ($proc.ProcessName -match 'node|tsx|next|pnpm')) {
                    try {
                        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
                        [void]$stoppedPids.Add($proc.Id)
                    } catch {}
                }
            }
        }
    }
}

# Stop background run-server.ps1 / repo-scoped node processes
$procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.CommandLine -and (
        $_.CommandLine -like "*$AppDataDir*" -or
        ($_.CommandLine -like "*$RootDir*" -and $_.Name -match 'node|powershell|pwsh|cmd')
    )
}
foreach ($p in $procs) {
    $procId = [int]$p.ProcessId
    if ($procId -ne $PID -and -not $stoppedPids.Contains($procId)) {
        try {
            Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
            [void]$stoppedPids.Add($procId)
        } catch {}
    }
}
Write-Host "  Stopped $($stoppedPids.Count) process(es)."

# 3. Remove Desktop & Start Menu shortcuts
Write-Step 'Removing Desktop and Start Menu shortcuts...'
$desktopShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'OpenMechanic.lnk'
$startMenuShortcut = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\OpenMechanic.lnk'

foreach ($lnk in @($desktopShortcut, $startMenuShortcut)) {
    if (Test-Path -LiteralPath $lnk) {
        Remove-Item -LiteralPath $lnk -Force
        Write-Host "  Removed $lnk"
    }
}

# 4. Clean up %LOCALAPPDATA%\OpenMechanic launcher scripts (preserve browser profile/logs unless -PurgeData)
if (Test-Path -LiteralPath $AppDataDir) {
    if ($PurgeData) {
        Write-Step "Purging $AppDataDir..."
        Remove-Item -LiteralPath $AppDataDir -Recurse -Force
    } else {
        Write-Step "Removing launcher scripts from $AppDataDir (preserving logs and browser profile)..."
        foreach ($item in @('run-server.ps1', 'start-openmechanic.cmd', 'open-app.ps1', 'OpenMechanic.ico')) {
            $target = Join-Path $AppDataDir $item
            if (Test-Path -LiteralPath $target) {
                Remove-Item -LiteralPath $target -Force
            }
        }
    }
}

# 5. Optional -PurgeData: drop PostgreSQL database & remove .data
if ($PurgeData) {
    Write-Step 'Purging PostgreSQL database and local media (.data)...'
    $dropdbCmd = Get-Command dropdb.exe -ErrorAction SilentlyContinue
    $dropdbExe = if ($dropdbCmd) { $dropdbCmd.Source } else { $null }
    if (-not $dropdbExe -and (Test-Path 'C:\Program Files\PostgreSQL\17\bin\dropdb.exe')) {
        $dropdbExe = 'C:\Program Files\PostgreSQL\17\bin\dropdb.exe'
    }
    if ($dropdbExe) {
        try {
            & $dropdbExe -h $PgHost -p $PgPort -U $PgUser --if-exists --force openmechanic
            if ($LASTEXITCODE -eq 0) {
                Write-Host "  Dropped PostgreSQL database 'openmechanic'."
            } else {
                Write-Warn "dropdb exited with code $LASTEXITCODE (you may need to drop 'openmechanic' manually)."
            }
        } catch {
            Write-Warn "Could not drop database 'openmechanic': $($_.Exception.Message)"
        }
    } else {
        Write-Warn "dropdb.exe not found; skipping PostgreSQL database drop."
    }

    $dataDir = Join-Path $RootDir '.data'
    if (Test-Path -LiteralPath $dataDir) {
        Remove-Item -LiteralPath $dataDir -Recurse -Force
        Write-Host "  Removed $dataDir"
    }
}

Write-Host ''
Write-Host '==> OpenMechanic Windows app uninstalled.' -ForegroundColor Green
if (-not $PurgeData) {
    Write-Host "    PostgreSQL database 'openmechanic', .env, and .data\media were PRESERVED."
    Write-Host '    Re-run with -PurgeData to delete database and local data as well.'
}
