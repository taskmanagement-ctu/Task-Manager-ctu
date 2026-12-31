@echo off
setlocal EnableExtensions EnableDelayedExpansion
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
    for /f "delims=" %%I in ('powershell -NoProfile -Command "(Get-ChildItem 'C:\Program Files\MongoDB' -Recurse -Filter 'mongod.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName"') do set "MONGOD=%%I"
)

if not defined MONGOD (
    echo [INFO] mongod.exe not found. Downloading portable MongoDB Server ZIP...
    echo        This does NOT require Administrator rights.
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
        "$ErrorActionPreference = 'Stop'; " ^
        "$ProgressPreference = 'SilentlyContinue'; " ^
        "$zip = Join-Path $env:TEMP 'mongodb-server.zip'; " ^
        "$ext = Join-Path $env:TEMP 'mongodb-server-extract'; " ^
        "if (Test-Path $ext) { Remove-Item $ext -Recurse -Force }; " ^
        "Invoke-WebRequest -Uri '%SERVER_ZIP_URL%' -OutFile $zip -UseBasicParsing; " ^
        "Expand-Archive -Path $zip -DestinationPath $ext -Force; " ^
        "$binSrc = (Get-ChildItem -Path $ext -Recurse -Directory -Filter 'bin' | Select-Object -First 1).FullName; " ^
        "if (-not $binSrc) { throw 'Could not find bin folder in MongoDB Server ZIP' }; " ^
        "Copy-Item -Path (Join-Path $binSrc '*') -Destination '%MONGO_BIN%' -Force; " ^
        "Remove-Item $zip, $ext -Recurse -Force -ErrorAction SilentlyContinue"
    if errorlevel 1 (
        echo [ERROR] Failed to download/extract portable MongoDB Server ZIP.
        echo         Check internet access or download manually from:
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
set "PORT_OPEN=0"
powershell -NoProfile -Command "if ((Test-NetConnection -ComputerName 127.0.0.1 -Port 27017 -WarningAction SilentlyContinue).TcpTestSucceeded) { exit 0 } else { exit 1 }" >nul 2>&1
if not errorlevel 1 set "PORT_OPEN=1"

if "%PORT_OPEN%"=="1" (
    echo [OK] MongoDB is already listening on 127.0.0.1:27017.
) else (
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
        "$cmd = '\"%MONGOD%\" --dbpath \"%MONGO_DATA%\" --logpath \"%MONGO_LOG_FILE%\" --bind_ip 127.0.0.1 --port 27017'; " ^
        "$wmi = [wmiclass]'Win32_Process'; " ^
        "$res = $wmi.Create($cmd, '%MONGO_HOME%', $null); " ^
        "if ($res.ReturnValue -ne 0) { exit $res.ReturnValue }"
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
    for /f "delims=" %%I in ('powershell -NoProfile -Command "(Get-ChildItem 'C:\Program Files\MongoDB\Tools' -Recurse -Filter 'mongodump.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName"') do set "MONGODUMP=%%I"
)
if not defined MONGORESTORE (
    for /f "delims=" %%I in ('powershell -NoProfile -Command "(Get-ChildItem 'C:\Program Files\MongoDB\Tools' -Recurse -Filter 'mongorestore.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName"') do set "MONGORESTORE=%%I"
)

if not defined MONGODUMP (
    echo [INFO] Downloading portable MongoDB Database Tools ZIP...
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
        "$ErrorActionPreference = 'Stop'; " ^
        "$ProgressPreference = 'SilentlyContinue'; " ^
        "$zip = Join-Path $env:TEMP 'mongodb-tools.zip'; " ^
        "$ext = Join-Path $env:TEMP 'mongodb-tools-extract'; " ^
        "if (Test-Path $ext) { Remove-Item $ext -Recurse -Force }; " ^
        "Invoke-WebRequest -Uri '%TOOLS_ZIP_URL%' -OutFile $zip -UseBasicParsing; " ^
        "Expand-Archive -Path $zip -DestinationPath $ext -Force; " ^
        "$binSrc = (Get-ChildItem -Path $ext -Recurse -Directory -Filter 'bin' | Select-Object -First 1).FullName; " ^
        "if (-not $binSrc) { throw 'Could not find bin folder in Database Tools ZIP' }; " ^
        "Copy-Item -Path (Join-Path $binSrc '*') -Destination '%MONGO_BIN%' -Force; " ^
        "Remove-Item $zip, $ext -Recurse -Force -ErrorAction SilentlyContinue"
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
:: 4. Read Atlas MONGODB_URI from backend\.env or prompt user
:: ============================================================================
echo.
echo [4/6] Getting MongoDB Atlas URI for migration...
set "ATLAS_URI="
set "DB_NAME=ct_task_manager"

if exist "%ENV_FILE%" (
    for /f "usebackq delims=" %%U in (`powershell -NoProfile -Command "$m = Get-Content -LiteralPath '%ENV_FILE%' | Where-Object { $_ -match '^MONGODB_URI=' } | Select-Object -First 1; if ($m) { ($m -replace '^MONGODB_URI=','').Trim().Trim('\"').Trim([char]39) }"`) do set "ATLAS_URI=%%U"
    for /f "usebackq delims=" %%D in (`powershell -NoProfile -Command "$m = Get-Content -LiteralPath '%ENV_FILE%' | Where-Object { $_ -match '^DATABASE_NAME=' } | Select-Object -First 1; if ($m) { ($m -replace '^DATABASE_NAME=','').Trim().Trim('\"').Trim([char]39) }"`) do set "DB_NAME=%%D"
)

set "IS_LOCAL_URI=0"
if defined ATLAS_URI (
    echo !ATLAS_URI! | findstr /I "127.0.0.1 localhost" >nul 2>&1
    if not errorlevel 1 set "IS_LOCAL_URI=1"
)

if not defined ATLAS_URI (
    echo [INFO] No MONGODB_URI found in backend\.env.
    if "%NO_PAUSE%"=="0" set /p "ATLAS_URI=Paste your MongoDB Atlas URI (or leave blank to skip migration): "
) else if "%IS_LOCAL_URI%"=="1" (
    echo [INFO] backend\.env already points to a local MongoDB URI.
    set "ATLAS_URI="
    if "%NO_PAUSE%"=="0" set /p "ATLAS_URI=Paste an Atlas URI to migrate now (or press Enter to skip migration): "
) else (
    echo [OK] Found Atlas MONGODB_URI in: %ENV_FILE%
)

:: ============================================================================
:: 5. Dump from Atlas and Restore to Local MongoDB
:: ============================================================================
echo.
echo [5/6] Migrating data from Atlas to local MongoDB...

if not defined ATLAS_URI (
    echo [SKIP] Skipping Atlas dump/restore because no Atlas URI was provided.
) else (
    for /f %%T in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd_HH-mm-ss"') do set "STAMP=%%T"
    set "BACKUP_DIR=%BACKUP_ROOT%\!STAMP!"
    if not exist "!BACKUP_DIR!" mkdir "!BACKUP_DIR!"

    echo [INFO] Dumping Atlas database to: !BACKUP_DIR!
    "%MONGODUMP%" --uri="!ATLAS_URI!" --out="!BACKUP_DIR!"
    if errorlevel 1 (
        echo.
        echo [ERROR] mongodump failed! Check your Atlas URI, internet connection,
        echo         and that this PC's IP is allowed in MongoDB Atlas Network Access.
        echo         Your .env file was NOT modified.
        goto FAIL
    )

    echo [INFO] Restoring backup into local MongoDB (%LOCAL_URI%)...
    "%MONGORESTORE%" --uri="%LOCAL_URI%" "!BACKUP_DIR!"
    if errorlevel 1 (
        echo.
        echo [ERROR] mongorestore failed! Check the error output above.
        echo         Your backup is safely stored at: !BACKUP_DIR!
        echo         Your .env file was NOT modified.
        goto FAIL
    )
    echo [OK] Data migrated successfully! Backup saved at: !BACKUP_DIR!
)

:: ============================================================================
:: 6. Update backend\.env to point to local MongoDB (with backup)
:: ============================================================================
echo.
echo [6/6] Updating backend\.env to use local MongoDB...

if not exist "%ENV_FILE%" (
    echo [WARN] Could not find %ENV_FILE%.
    echo        Set these values manually in your backend\.env:
    echo        MONGODB_URI=%LOCAL_URI%
    echo        DATABASE_NAME=%DB_NAME%
) else (
    if "%IS_LOCAL_URI%"=="0" if not exist "%ENV_FILE%.atlas.bak" (
        copy /Y "%ENV_FILE%" "%ENV_FILE%.atlas.bak" >nul
        echo [OK] Backed up original .env to: %ENV_FILE%.atlas.bak
    )
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
        "$p = '%ENV_FILE%'; " ^
        "$content = Get-Content -LiteralPath $p; " ^
        "$found = $false; " ^
        "$new = $content | ForEach-Object { if ($_ -match '^MONGODB_URI=') { $found = $true; 'MONGODB_URI=%LOCAL_URI%' } else { $_ } }; " ^
        "if (-not $found) { $new += 'MONGODB_URI=%LOCAL_URI%' }; " ^
        "Set-Content -LiteralPath $p -Value $new -Encoding UTF8"
    echo [OK] Updated MONGODB_URI=%LOCAL_URI% in %ENV_FILE%
)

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

:FAIL
echo.
echo [FAILED] Setup did not complete. See the error message above.
if "%NO_PAUSE%"=="0" pause
exit /b 1
