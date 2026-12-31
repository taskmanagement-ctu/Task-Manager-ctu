@echo off
setlocal EnableExtensions
title Setup Portable Local MongoDB (No Admin) - CTU Task Manager

:: ============================================================================
:: Portable / Standard-User MongoDB Setup & Atlas Migration
:: Works WITHOUT Administrator rights or UAC!
:: Pass --no-pause for non-interactive / automated runs.
:: ============================================================================

set "NO_PAUSE=0"
if /I "%~1"=="--no-pause" set "NO_PAUSE=1"

echo ============================================================================
echo   CTU Task Manager - Portable Local MongoDB Setup (NO ADMIN REQUIRED)
echo ============================================================================
echo.

set "REPO_DIR=%~dp0"
if "%REPO_DIR:~-1%"=="\" set "REPO_DIR=%REPO_DIR:~0,-1%"
set "ENV_FILE=%REPO_DIR%\ct-task-manager\backend\.env"

set "MONGO_HOME=%USERPROFILE%\mongodb-local"
set "MONGO_BIN=%MONGO_HOME%\bin"
set "MONGO_DATA=%MONGO_HOME%\data\db"
set "MONGO_LOGS=%MONGO_HOME%\logs"
set "MONGO_LOG_FILE=%MONGO_LOGS%\mongod.log"
set "BACKUP_ROOT=%USERPROFILE%\mongodb-backup"
set "LOCAL_URI=mongodb://127.0.0.1:27017"

:: Official portable ZIP URLs (no MSI / no Admin required)
set "SERVER_ZIP_URL=https://fastdl.mongodb.org/windows/mongodb-windows-x86_64-8.0.6.zip"
set "TOOLS_ZIP_URL=https://fastdl.mongodb.org/tools/db/mongodb-database-tools-windows-x86_64-100.12.0.zip"

if not exist "%MONGO_BIN%" mkdir "%MONGO_BIN%"
if not exist "%MONGO_DATA%" mkdir "%MONGO_DATA%"
if not exist "%MONGO_LOGS%" mkdir "%MONGO_LOGS%"
if not exist "%BACKUP_ROOT%" mkdir "%BACKUP_ROOT%"

:: ============================================================================
:: 1. Locate or download portable mongod.exe (No Admin)
:: ============================================================================
echo [1/6] Checking for mongod.exe...
set "MONGOD="

if exist "%MONGO_BIN%\mongod.exe" set "MONGOD=%MONGO_BIN%\mongod.exe"
if not defined MONGOD for /f "delims=" %%I in ('where mongod 2^>nul') do if not defined MONGOD set "MONGOD=%%I"
if not defined MONGOD (
    for /f "usebackq delims=" %%I in (`powershell -NoProfile -Command "(Get-ChildItem 'C:\Program Files\MongoDB' -Recurse -Filter 'mongod.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName"`) do set "MONGOD=%%I"
)

if not defined MONGOD (
    echo [INFO] mongod.exe not found. Downloading portable MongoDB Server ZIP ^(~741 MB^)...
    echo        This does NOT require Administrator rights.
    call :DOWNLOAD_AND_EXTRACT_BIN "%SERVER_ZIP_URL%" "mongodb-server"
    if errorlevel 1 (
        echo [ERROR] Failed to download/extract portable MongoDB Server ZIP.
        echo         Check internet/firewall access or download manually from:
        echo         https://www.mongodb.com/try/download/community ^(choose Package: zip^)
        echo         and extract bin\* into: %MONGO_BIN%
        goto FAIL
    )
    set "MONGOD=%MONGO_BIN%\mongod.exe"
)

if not exist "%MONGOD%" (
    echo [ERROR] mongod.exe not found at %MONGOD%.
    goto FAIL
)
echo [OK] Found mongod: %MONGOD%

:: ============================================================================
:: 2. Start portable mongod.exe detached on 127.0.0.1:27017
:: ============================================================================
echo.
echo [2/6] Starting local MongoDB process on 127.0.0.1:27017...
powershell -NoProfile -Command "if ((Test-NetConnection -ComputerName 127.0.0.1 -Port 27017 -WarningAction SilentlyContinue).TcpTestSucceeded) { exit 0 } else { exit 1 }" >nul 2>&1
if not errorlevel 1 (
    echo [OK] MongoDB is already listening on 127.0.0.1:27017.
) else (
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
        "$q = [char]34; " ^
        "$cmd = $q + $env:MONGOD + $q + ' --dbpath ' + $q + $env:MONGO_DATA + $q + ' --logpath ' + $q + $env:MONGO_LOG_FILE + $q + ' --bind_ip 127.0.0.1 --port 27017'; " ^
        "$wmi = [wmiclass]'Win32_Process'; " ^
        "$res = $wmi.Create($cmd, $env:MONGO_HOME, $null); " ^
        "if ($res.ReturnValue -ne 0) { Write-Host ('[ERROR] Win32_Process.Create returned ' + $res.ReturnValue); exit $res.ReturnValue }"
    if errorlevel 1 (
        echo [ERROR] Failed to launch mongod.exe.
        goto FAIL
    )

    echo [INFO] Waiting for MongoDB port 27017 to become ready...
    powershell -NoProfile -Command ^
        "for ($i = 0; $i -lt 30; $i++) { " ^
        "  if ((Test-NetConnection -ComputerName 127.0.0.1 -Port 27017 -WarningAction SilentlyContinue).TcpTestSucceeded) { exit 0 }; " ^
        "  Start-Sleep -Seconds 1 " ^
        "}; exit 1"
    if errorlevel 1 (
        echo [ERROR] MongoDB did not start listening on port 27017.
        echo         Check log file: %MONGO_LOG_FILE%
        goto FAIL
    )
    echo [OK] Local MongoDB is RUNNING detached on 127.0.0.1:27017.
)

:: ============================================================================
:: 3. Locate or download portable mongodump / mongorestore (No Admin)
:: ============================================================================
echo.
echo [3/6] Checking MongoDB Database Tools (mongodump / mongorestore)...
set "MONGODUMP="
set "MONGORESTORE="

if exist "%MONGO_BIN%\mongodump.exe" set "MONGODUMP=%MONGO_BIN%\mongodump.exe"
if exist "%MONGO_BIN%\mongorestore.exe" set "MONGORESTORE=%MONGO_BIN%\mongorestore.exe"

if not defined MONGODUMP for /f "delims=" %%I in ('where mongodump 2^>nul') do if not defined MONGODUMP set "MONGODUMP=%%I"
if not defined MONGORESTORE for /f "delims=" %%I in ('where mongorestore 2^>nul') do if not defined MONGORESTORE set "MONGORESTORE=%%I"

if not defined MONGODUMP if exist "%USERPROFILE%\MongoDB\bin\mongodump.exe" set "MONGODUMP=%USERPROFILE%\MongoDB\bin\mongodump.exe"
if not defined MONGORESTORE if exist "%USERPROFILE%\MongoDB\bin\mongorestore.exe" set "MONGORESTORE=%USERPROFILE%\MongoDB\bin\mongorestore.exe"

if not defined MONGODUMP (
    for /f "usebackq delims=" %%I in (`powershell -NoProfile -Command "(Get-ChildItem 'C:\Program Files\MongoDB\Tools' -Recurse -Filter 'mongodump.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName"`) do set "MONGODUMP=%%I"
)
if not defined MONGORESTORE (
    for /f "usebackq delims=" %%I in (`powershell -NoProfile -Command "(Get-ChildItem 'C:\Program Files\MongoDB\Tools' -Recurse -Filter 'mongorestore.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName"`) do set "MONGORESTORE=%%I"
)

if not defined MONGODUMP (
    echo [INFO] Downloading portable MongoDB Database Tools ZIP ^(~67 MB^)...
    call :DOWNLOAD_AND_EXTRACT_BIN "%TOOLS_ZIP_URL%" "mongodb-tools"
    if errorlevel 1 (
        echo [ERROR] Failed to download/extract MongoDB Database Tools ZIP.
        echo         Download manually from https://www.mongodb.com/try/download/database-tools ^(choose zip^)
        echo         and extract bin\* into: %MONGO_BIN%
        goto FAIL
    )
    set "MONGODUMP=%MONGO_BIN%\mongodump.exe"
    set "MONGORESTORE=%MONGO_BIN%\mongorestore.exe"
)

if not exist "%MONGODUMP%" (
    echo [ERROR] mongodump.exe still not found.
    goto FAIL
)
if not exist "%MONGORESTORE%" (
    echo [ERROR] mongorestore.exe still not found.
    goto FAIL
)
echo [OK] Found mongodump:    %MONGODUMP%
echo [OK] Found mongorestore: %MONGORESTORE%

:: ============================================================================
:: 4-6. Read Atlas URI, Dump, Restore, and Update backend\.env (No BOM)
::      Done in PowerShell to avoid cmd.exe mangling &, !, %, or ^ in URIs.
:: ============================================================================
echo.
echo [4/6] Checking MongoDB Atlas URI from backend\.env...
echo [5/6] Migrating data from Atlas to local MongoDB...
echo [6/6] Updating backend\.env to use local MongoDB...

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
    "$ErrorActionPreference = 'Stop'; " ^
    "$envFile = $env:ENV_FILE; " ^
    "$localUri = $env:LOCAL_URI; " ^
    "$backupRoot = $env:BACKUP_ROOT; " ^
    "$mongodump = $env:MONGODUMP; " ^
    "$mongorestore = $env:MONGORESTORE; " ^
    "$noPause = ($env:NO_PAUSE -eq '1'); " ^
    "$atlasUri = ''; " ^
    "$dbName = 'ct_task_manager'; " ^
    "$isLocalUri = $false; " ^
    "if (Test-Path -LiteralPath $envFile) { " ^
    "  $lines = Get-Content -LiteralPath $envFile; " ^
    "  $mUri = $lines | Where-Object { $_ -match '^\s*\uFEFF?MONGODB_URI=' } | Select-Object -First 1; " ^
    "  if ($mUri) { $atlasUri = ($mUri -replace '^\s*\uFEFF?MONGODB_URI=','').Trim().Trim([char]34).Trim([char]39) }; " ^
    "  $mDb = $lines | Where-Object { $_ -match '^\s*\uFEFF?DATABASE_NAME=' } | Select-Object -First 1; " ^
    "  if ($mDb) { $dbName = ($mDb -replace '^\s*\uFEFF?DATABASE_NAME=','').Trim().Trim([char]34).Trim([char]39) }; " ^
    "}; " ^
    "if ($atlasUri -and ($atlasUri -match '127\.0\.0\.1|localhost')) { $isLocalUri = $true }; " ^
    "if (-not $atlasUri) { " ^
    "  Write-Host '[INFO] No MONGODB_URI found in backend\.env.'; " ^
    "  if (-not $noPause) { $atlasUri = (Read-Host 'Paste your MongoDB Atlas URI (or leave blank to skip migration)').Trim() }; " ^
    "} elseif ($isLocalUri) { " ^
    "  Write-Host '[INFO] backend\.env already points to a local MongoDB URI.'; " ^
    "  $atlasUri = ''; " ^
    "  if (-not $noPause) { $atlasUri = (Read-Host 'Paste an Atlas URI to migrate now (or press Enter to skip migration)').Trim() }; " ^
    "} else { " ^
    "  Write-Host ('[OK] Found Atlas MONGODB_URI in: ' + $envFile); " ^
    "}; " ^
    "if (-not $atlasUri) { " ^
    "  Write-Host '[SKIP] Skipping Atlas dump/restore because no Atlas URI was provided.'; " ^
    "} else { " ^
    "  $stamp = Get-Date -Format 'yyyy-MM-dd_HH-mm-ss'; " ^
    "  $backupDir = Join-Path $backupRoot $stamp; " ^
    "  New-Item -ItemType Directory -Path $backupDir -Force | Out-Null; " ^
    "  Write-Host ('[INFO] Dumping Atlas database to: ' + $backupDir); " ^
    "  & $mongodump ('--uri=' + $atlasUri) ('--out=' + $backupDir); " ^
    "  if ($LASTEXITCODE -ne 0) { " ^
    "    Write-Host '[ERROR] mongodump failed! Check Atlas URI, internet, and Atlas Network Access IP whitelist.'; " ^
    "    Write-Host '        Your .env file was NOT modified.'; " ^
    "    exit 1; " ^
    "  }; " ^
    "  $bsonCount = (Get-ChildItem -Path $backupDir -Recurse -Filter '*.bson' -ErrorAction SilentlyContinue | Measure-Object).Count; " ^
    "  if ($bsonCount -eq 0) { " ^
    "    Write-Host '[ERROR] mongodump produced no .bson files. Aborting before modifying .env.'; " ^
    "    exit 1; " ^
    "  }; " ^
    "  Write-Host ('[INFO] Restoring ' + $bsonCount + ' collection(s) into local MongoDB (' + $localUri + ')...'); " ^
    "  & $mongorestore ('--uri=' + $localUri) $backupDir; " ^
    "  if ($LASTEXITCODE -ne 0) { " ^
    "    Write-Host ('[ERROR] mongorestore failed! Backup safely stored at: ' + $backupDir); " ^
    "    Write-Host '        Your .env file was NOT modified.'; " ^
    "    exit 1; " ^
    "  }; " ^
    "  Write-Host ('[OK] Data migrated successfully! Backup saved at: ' + $backupDir); " ^
    "}; " ^
    "if (-not (Test-Path -LiteralPath $envFile)) { " ^
    "  Write-Host ('[WARN] Could not find ' + $envFile); " ^
    "  Write-Host ('       Set manually: MONGODB_URI=' + $localUri + ' and DATABASE_NAME=' + $dbName); " ^
    "} else { " ^
    "  $bakFile = $envFile + '.atlas.bak'; " ^
    "  if ((-not $isLocalUri) -and (-not (Test-Path -LiteralPath $bakFile))) { " ^
    "    Copy-Item -LiteralPath $envFile -Destination $bakFile -Force; " ^
    "    Write-Host ('[OK] Backed up original .env to: ' + $bakFile); " ^
    "  }; " ^
    "  $content = Get-Content -LiteralPath $envFile; " ^
    "  $found = $false; " ^
    "  $updated = @(); " ^
    "  foreach ($line in $content) { " ^
    "    $clean = $line -replace '^\uFEFF',''; " ^
    "    if ($clean -match '^\s*MONGODB_URI=') { $found = $true; $updated += ('MONGODB_URI=' + $localUri) } else { $updated += $clean }; " ^
    "  }; " ^
    "  if (-not $found) { $updated += ('MONGODB_URI=' + $localUri) }; " ^
    "  $utf8NoBom = New-Object System.Text.UTF8Encoding($false); " ^
    "  [System.IO.File]::WriteAllLines($envFile, $updated, $utf8NoBom); " ^
    "  Write-Host ('[OK] Updated MONGODB_URI=' + $localUri + ' in ' + $envFile); " ^
    "}"
if errorlevel 1 goto FAIL

echo.
echo ============================================================================
echo   SETUP COMPLETE! (Portable MongoDB running at %LOCAL_URI%)
echo   Data folder: %MONGO_DATA%
echo   Log file:    %MONGO_LOG_FILE%
echo   Next step:   Restart your backend (stop-all.bat then start-all.bat)
echo ============================================================================
echo.
if "%NO_PAUSE%"=="0" pause
exit /b 0

:: ============================================================================
:: Helper: Download ZIP via curl.exe (with TLS 1.2+ PowerShell fallback)
::         and extract bin\* into %MONGO_BIN% using tar.exe (Expand-Archive fallback)
:: ============================================================================
:DOWNLOAD_AND_EXTRACT_BIN
set "DL_URL=%~1"
set "DL_NAME=%~2"
set "DL_ZIP=%TEMP%\%DL_NAME%.zip"
set "DL_EXT=%TEMP%\%DL_NAME%-extract"

if exist "%DL_ZIP%" del /f /q "%DL_ZIP%" >nul 2>&1
if exist "%DL_EXT%" rmdir /s /q "%DL_EXT%" >nul 2>&1

where curl.exe >nul 2>&1
if not errorlevel 1 (
    echo [INFO] Downloading with curl.exe...
    curl.exe -fSL --retry 3 --retry-delay 2 -o "%DL_ZIP%" "%DL_URL%"
    if not errorlevel 1 goto EXTRACT_BIN
    echo [WARN] curl.exe download failed. Falling back to PowerShell with TLS 1.2+...
)

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
    "$ErrorActionPreference = 'Stop'; " ^
    "$ProgressPreference = 'SilentlyContinue'; " ^
    "try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 -bor 12288 } catch { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 }; " ^
    "Invoke-WebRequest -Uri $env:DL_URL -OutFile $env:DL_ZIP -UseBasicParsing"
if errorlevel 1 (
    if exist "%DL_ZIP%" del /f /q "%DL_ZIP%" >nul 2>&1
    exit /b 1
)

:EXTRACT_BIN
echo [INFO] Extracting %DL_NAME%.zip into %MONGO_BIN%...
mkdir "%DL_EXT%" >nul 2>&1
set "EXTRACT_OK=0"

where tar.exe >nul 2>&1
if not errorlevel 1 (
    tar.exe -xf "%DL_ZIP%" -C "%DL_EXT%"
    if not errorlevel 1 set "EXTRACT_OK=1"
)

if "%EXTRACT_OK%"=="0" (
    echo [INFO] Falling back to PowerShell Expand-Archive...
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
        "$ErrorActionPreference = 'Stop'; " ^
        "$ProgressPreference = 'SilentlyContinue'; " ^
        "Expand-Archive -LiteralPath $env:DL_ZIP -DestinationPath $env:DL_EXT -Force"
    if errorlevel 1 (
        del /f /q "%DL_ZIP%" >nul 2>&1
        rmdir /s /q "%DL_EXT%" >nul 2>&1
        exit /b 1
    )
)

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
    "$ErrorActionPreference = 'Stop'; " ^
    "$binSrc = (Get-ChildItem -LiteralPath $env:DL_EXT -Recurse -Directory -Filter 'bin' | Select-Object -First 1).FullName; " ^
    "if (-not $binSrc) { throw 'Could not find bin folder inside extracted archive' }; " ^
    "Copy-Item -Path (Join-Path $binSrc '*') -Destination $env:MONGO_BIN -Force"
if errorlevel 1 (
    del /f /q "%DL_ZIP%" >nul 2>&1
    rmdir /s /q "%DL_EXT%" >nul 2>&1
    exit /b 1
)

del /f /q "%DL_ZIP%" >nul 2>&1
rmdir /s /q "%DL_EXT%" >nul 2>&1
exit /b 0

:FAIL
echo.
echo [FAILED] Setup did not complete. See the error message above.
if "%NO_PAUSE%"=="0" pause
exit /b 1
