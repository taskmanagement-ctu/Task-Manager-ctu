param(
    [string]$PrimaryBackupRoot = "D:\mongodb-backup",
    [string]$SecondaryBackupRoot = (Join-Path $env:USERPROFILE "mongodb-backup"),
    [string]$MongoUri = "mongodb://127.0.0.1:27017",
    [int]$KeepOnPrimary = 30,
    [int]$KeepOnSecondary = 7
)

$ErrorActionPreference = "Stop"

$mongodump = Join-Path $env:USERPROFILE "mongodb-local\bin\mongodump.exe"
$localLogsDir = Join-Path $env:USERPROFILE "mongodb-local\logs"
$stamp = Get-Date -Format "yyyy-MM-dd_HH-mm-ss"
$timestampPattern = '^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$'

foreach ($dir in @($PrimaryBackupRoot, $SecondaryBackupRoot, $localLogsDir)) {
    if (-not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
}

$logFiles = @(
    (Join-Path $PrimaryBackupRoot "backup.log"),
    (Join-Path $localLogsDir "backup.log")
)

function Write-BackupLog {
    param([string]$Message)
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $Message"
    Write-Output $line
    foreach ($lf in $logFiles) {
        try {
            Add-Content -LiteralPath $lf -Value $line -Encoding UTF8
        } catch {
            # Ignore secondary log write failures
        }
    }
}

function Prune-OldBackups {
    param(
        [string]$Root,
        [int]$KeepCount
    )
    $folders = Get-ChildItem -LiteralPath $Root -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match $timestampPattern } |
        Sort-Object Name -Descending
    if ($folders.Count -gt $KeepCount) {
        $toRemove = $folders | Select-Object -Skip $KeepCount
        foreach ($old in $toRemove) {
            Remove-Item -LiteralPath $old.FullName -Recurse -Force
            Write-BackupLog "Pruned old backup: $($old.FullName)"
        }
    }
}

try {
    if (-not (Test-Path -LiteralPath $mongodump)) {
        throw "mongodump.exe not found at $mongodump"
    }

    # Fast TCP readiness check on 127.0.0.1:27017
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect("127.0.0.1", 27017, $null, $null)
        $connected = $iar.AsyncWaitHandle.WaitOne(3000, $false)
        if (-not $connected -or -not $client.Connected) {
            throw "Local MongoDB is not listening on 127.0.0.1:27017"
        }
        $client.EndConnect($iar)
    } finally {
        $client.Close()
    }

    $primaryTarget = Join-Path $PrimaryBackupRoot $stamp
    $secondaryTarget = Join-Path $SecondaryBackupRoot $stamp

    Write-BackupLog "Starting mongodump to primary backup location: $primaryTarget"
    $prevErrorPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $dumpOutput = & $mongodump --uri="$MongoUri" --out="$primaryTarget" 2>&1
        $dumpExit = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevErrorPref
    }
    if ($dumpExit -ne 0) {
        $tail = ($dumpOutput | Select-Object -Last 10) -join " | "
        throw "mongodump failed (exit $dumpExit): $tail"
    }

    $ctTaskDir = Join-Path $primaryTarget "ct_task_manager"
    $bsonFiles = Get-ChildItem -LiteralPath $ctTaskDir -Filter "*.bson" -ErrorAction SilentlyContinue
    if (-not $bsonFiles -or $bsonFiles.Count -eq 0) {
        throw "Backup verification failed: no .bson files found in $ctTaskDir"
    }

    $primarySizeBytes = (Get-ChildItem -LiteralPath $primaryTarget -Recurse -File | Measure-Object Length -Sum).Sum
    $primarySizeMB = [math]::Round($primarySizeBytes / 1MB, 2)
    Write-BackupLog "Primary backup complete: $primaryTarget ($($bsonFiles.Count) ct_task_manager .bson files, $primarySizeMB MB)"

    # Mirror backup to C: as secondary local copy
    if (Test-Path -LiteralPath $secondaryTarget) {
        Remove-Item -LiteralPath $secondaryTarget -Recurse -Force
    }
    Copy-Item -LiteralPath $primaryTarget -Destination $secondaryTarget -Recurse -Force
    $secondarySizeBytes = (Get-ChildItem -LiteralPath $secondaryTarget -Recurse -File | Measure-Object Length -Sum).Sum
    if ($secondarySizeBytes -ne $primarySizeBytes) {
        throw "Secondary copy size mismatch: D=$primarySizeBytes bytes vs C=$secondarySizeBytes bytes"
    }
    $secondarySizeMB = [math]::Round($secondarySizeBytes / 1MB, 2)
    Write-BackupLog "Secondary backup mirrored: $secondaryTarget ($secondarySizeMB MB, byte-size verified)"

    Set-Content -LiteralPath (Join-Path $PrimaryBackupRoot "LATEST.txt") -Value $primaryTarget -Encoding UTF8
    Set-Content -LiteralPath (Join-Path $SecondaryBackupRoot "LATEST.txt") -Value $secondaryTarget -Encoding UTF8

    Prune-OldBackups -Root $PrimaryBackupRoot -KeepCount $KeepOnPrimary
    Prune-OldBackups -Root $SecondaryBackupRoot -KeepCount $KeepOnSecondary

    Write-BackupLog "Dual-location backup completed successfully."
    exit 0
} catch {
    Write-BackupLog "ERROR: $($_.Exception.Message)"
    exit 1
}
