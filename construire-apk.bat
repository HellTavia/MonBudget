@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
echo === Mon Budget : construction de l'APK ===
where node >nul 2>&1 || (echo [ERREUR] Node.js introuvable. Installe-le depuis https://nodejs.org & pause & exit /b 1)

if not defined JAVA_HOME if exist "C:\Program Files\Android\Android Studio\jbr\bin\java.exe" set "JAVA_HOME=C:\Program Files\Android\Android Studio\jbr"
if not defined ANDROID_HOME if exist "%LOCALAPPDATA%\Android\Sdk" set "ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk"
if not defined ANDROID_HOME (echo [ERREUR] SDK Android introuvable. Installe Android Studio. & pause & exit /b 1)
echo sdk.dir=%ANDROID_HOME:\=\\%> android\local.properties

echo [1/4] Installation des dependances...
call npm install || goto :err
echo [2/4] Tests du lecteur CSV/TXT...
call npm test || goto :err
echo [3/4] Construction de l'appli web + synchro Android...
call npm run build || goto :err
call npx cap sync android || goto :err
echo [4/4] Compilation de l'APK (premiere fois : quelques minutes)...
pushd android
call gradlew.bat assembleDebug || (popd & goto :err)
popd
copy /y "android\app\build\outputs\apk\debug\app-debug.apk" "MonBudget.apk" >nul
echo.
echo === OK : MonBudget.apk est pret dans %CD% ===
pause
exit /b 0
:err
echo.
echo [ERREUR] La construction a echoue, voir le message ci-dessus.
pause
exit /b 1
