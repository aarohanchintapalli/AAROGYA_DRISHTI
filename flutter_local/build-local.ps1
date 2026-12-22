param([switch]$UseExistingAndroidBuild, [string]$FlutterDir = "$env:USERPROFILE\sdk-drishti\flutter")
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$env:Path = "$FlutterDir\bin;$env:Path"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:FLUTTER_SUPPRESS_ANALYTICS = 'true'
if (!$UseExistingAndroidBuild) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File ..\android-local\build-local.ps1
    if ($LASTEXITCODE) { throw 'Build the Android offline assets first.' }
}
New-Item -ItemType Directory -Force -Path assets | Out-Null
Copy-Item ..\android-local\app\build\render133\offlineAssets\villages.json assets\
Copy-Item ..\android-local\app\src\main\res\drawable-nodpi\drishti_mark.png assets\brand.png
@("sdk.dir=$($env:ANDROID_HOME.Replace('\','/'))","flutter.sdk=$($FlutterDir.Replace('\','/'))") | Set-Content android\local.properties -Encoding ascii
$rev = git rev-parse --short HEAD
flutter pub get
if ($LASTEXITCODE) { throw 'Flutter packages unavailable' }
flutter build apk --release --dart-define="REVISION=$rev"
if ($LASTEXITCODE) { throw 'Flutter release build failed' }
& "$env:ANDROID_HOME\build-tools\35.0.0\apksigner.bat" verify --verbose build\app\outputs\flutter-apk\app-release.apk
if ($LASTEXITCODE) { throw 'Signature failed' }
& "$PSScriptRoot\check-apk.ps1"
