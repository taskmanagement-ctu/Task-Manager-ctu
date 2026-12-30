@echo off
setlocal EnableExtensions EnableDelayedExpansion
title Setup Local MongoDB (Option A) - CTU Task Manager

:: ============================================================================
:: 1. Ensure Administrator Privileges (needed to install/start MongoDB service)
:: ============================================================================
net session >nul 2>&1
if errorlevel 1 (
    echo [INFO] Requesting Administrator privileges...
    powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)

echo ============================================================================
echo   CTU Task Manager - Local MongoDB Setup ^& Atlas Migration (Option A)
echo ============================================================================
echo.

set "REPO_DIR=%~dp0"
if "%REPO_DIR:~-1%"=="\" set "REPO_DIR=%REPO_DIR:~0,-1%"
set "ENV_FILE=%REPO_DIR%\ct-task-manager\backend\.env"
set "BACKUP_ROOT=C:\mongodb-backup"
set "LOCAL_URI=mongodb://127.0.0.1:27017"

:: ============================================================================
:: 2. Install MongoDB Community Server if not already installed
:: ============================================================================
echo [1/6] Checking MongoDB Community Server...
set "HAS_MONGO_SVC=0"
sc query MongoDB >nul 2>&1
if not errorlevel 1 set "HAS_MONGO_SVC=1"

if "%HAS_MONGO_SVC%"=="0" (
    echo [INFO] MongoDB Windows service not found. Checking winget...
    where winget >nul 2>&1
    if errorlevel 1 (
        echo [ERROR] winget is not available on this PC.
        echo         Please download and install MongoDB Community Server MSI manually:
        echo         https://www.mongodb.com/try/download/community
        echo         Keep "Install MongoDB as a Service" checked, then re-run this script.
        pause
        exit /b 1
    )

    echo [INFO] Installing MongoDB Community Server via winget...
    winget install --id MongoDB.Server -e --accept-source-agreements --accept-package-agreements
    if errorlevel 1 (
        echo [ERROR] Failed to install MongoDB Server automatically.
        echo         Please install manually from https://www.mongodb.com/try/download/community
        echo         and re-run this script.
        pause
        exit /b 1
    )
) else (
    echo [OK] MongoDB Windows service is already installed.
)

:: ============================================================================
:: 3. Ensure MongoDB service is running
:: ============================================================================
echo.
echo [2/6] Ensuring MongoDB service is running...
sc query MongoDB | findstr /I "RUNNING" >nul 2>&1
if errorlevel 1 (
    net start MongoDB
    if errorlevel 1 (
        echo [ERROR] Could not start the MongoDB service. Check services.msc for details.
        pause
        exit /b 1
    )
)
echo [OK] MongoDB service is RUNNING on 127.0.0.1:27017.

:: ============================================================================
:: 4. Locate or install MongoDB Database Tools (mongodump / mongorestore)
:: ============================================================================
echo.
echo [3/6] Checking MongoDB Database Tools (mongodump / mongorestore)...
set "MONGODUMP="
set "MONGORESTORE="

for /f "delims=" %%I in ('where mongodump 2^>nul') do if not defined MONGODUMP set "MONGODUMP=%%I"
for /f "delims=" %%I in ('where mongorestore 2^>nul') do if not defined MONGORESTORE set "MONGORESTORE=%%I"

if not defined MONGODUMP (
    for /f "delims=" %%I in ('powershell -NoProfile -Command "(Get-ChildItem 'C:\Program Files\MongoDB\Tools' -Recurse -Filter 'mongodump.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName"') do set "MONGODUMP=%%I"
)
if not defined MONGORESTORE (
    for /f "delims=" %%I in ('powershell -NoProfile -Command "(Get-ChildItem 'C:\Program Files\MongoDB\Tools' -Recurse -Filter 'mongorestore.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName"') do set "MONGORESTORE=%%I"
)
if not defined MONGODUMP if exist "%USERPROFILE%\MongoDB\bin\mongodump.exe" set "MONGODUMP=%USERPROFILE%\MongoDB\bin\mongodump.exe"
if not defined MONGORESTORE if exist "%USERPROFILE%\MongoDB\bin\mongorestore.exe" set "MONGORESTORE=%USERPROFILE%\MongoDB\bin\mongorestore.exe"

if not defined MONGODUMP (
    echo [INFO] Installing MongoDB Database Tools via winget...
    where winget >nul 2>&1
    if errorlevel 1 (
        echo [ERROR] winget is not available. Download Database Tools from:
        echo         https://www.mongodb.com/try/download/database-tools
        pause
        exit /b 1
    )
    winget install --id MongoDB.DatabaseTools -e --accept-source-agreements --accept-package-agreements
    for /f "delims=" %%I in ('powershell -NoProfile -Command "(Get-ChildItem 'C:\Program Files\MongoDB\Tools' -Recurse -Filter 'mongodump.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName"') do set "MONGODUMP=%%I"
    for /f "delims=" %%I in ('powershell -NoProfile -Command "(Get-ChildItem 'C:\Program Files\MongoDB\Tools' -Recurse -Filter 'mongorestore.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName"') do set "MONGORESTORE=%%I"
)

if not defined MONGODUMP (
    echo [ERROR] mongodump.exe still not found. Install MongoDB Database Tools and re-run.
    pause
    exit /b 1
)
if not defined MONGORESTORE (
    echo [ERROR] mongorestore.exe still not found. Install MongoDB Database Tools and re-run.
    pause
    exit /b 1
)
echo [OK] Found mongodump:    %MONGODUMP%
echo [OK] Found mongorestore: %MONGORESTORE%

:: ============================================================================
:: 5. Read Atlas MONGODB_URI from backend\.env or prompt user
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
    set /p "ATLAS_URI=Paste your MongoDB Atlas URI (or leave blank to skip migration): "
) else if "%IS_LOCAL_URI%"=="1" (
    echo [INFO] backend\.env already points to a local MongoDB URI.
    set "ATLAS_URI="
    set /p "ATLAS_URI=Paste an Atlas URI to migrate now (or press Enter to skip migration): "
) else (
    echo [OK] Found Atlas MONGODB_URI in: %ENV_FILE%
)

:: ============================================================================
:: 6. Dump from Atlas and Restore to Local MongoDB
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
        pause
        exit /b 1
    )

    echo [INFO] Restoring backup into local MongoDB (%LOCAL_URI%)...
    "%MONGORESTORE%" --uri="%LOCAL_URI%" "!BACKUP_DIR!"
    if errorlevel 1 (
        echo.
        echo [ERROR] mongorestore failed! Check the error output above.
        echo         Your backup is safely stored at: !BACKUP_DIR!
        echo         Your .env file was NOT modified.
        pause
        exit /b 1
    )
    echo [OK] Data migrated successfully! Backup saved at: !BACKUP_DIR!
)

:: ============================================================================
:: 7. Update backend\.env to point to local MongoDB (with backup)
:: ============================================================================
echo.
echo [6/6] Updating backend\.env to use local MongoDB...

if not exist "%ENV_FILE%" (
    echo [WARN] Could not find %ENV_FILE%.
    echo        Set these values manually in your backend\.env:
    echo        MONGODB_URI=%LOCAL_URI%
    echo        DATABASE_NAME=%DB_NAME%
) else (
    if "%IS_LOCAL_URI%"=="0" (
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

:: ============================================================================
:: 8. Quick port verification
:: ============================================================================
echo.
echo [CHECK] Verifying local MongoDB is listening on 127.0.0.1:27017...
powershell -NoProfile -Command "$ok = Test-NetConnection -ComputerName 127.0.0.1 -Port 27017 -WarningAction SilentlyContinue; if ($ok.TcpTestSucceeded) { Write-Host '[OK] Local MongoDB port 27017 is open and ready!' } else { Write-Host '[WARN] Port 27017 did not respond. Check MongoDB service.' }"

echo.
echo ============================================================================
echo   SETUP COMPLETE!
echo   Next step: Restart your backend (stop-all.bat then start-all.bat)
echo   You should see: "MongoDB connected successfully"
echo ============================================================================
echo.
pause
endlocal
