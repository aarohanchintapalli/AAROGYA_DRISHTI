param([string]$Apk = "$PSScriptRoot\build\app\outputs\flutter-apk\app-release.apk")
$ErrorActionPreference = 'Stop'
$tools = "$env:LOCALAPPDATA\Android\Sdk\build-tools\35.0.0"
& "$tools\apksigner.bat" verify --verbose "$Apk"
if($LASTEXITCODE){ throw 'Invalid signature' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path $Apk).Path)
try {
    foreach($name in @('assets/wake/vosk-model-small-en-us-0.15.zip','assets/wake/LICENSE-vosk.txt','assets/wake/wake-notice.txt','lib/arm64-v8a/libvosk.so','lib/x86_64/libvosk.so','assets/ocr/eng.traineddata.bin','assets/ocr/tesseract-core-lstm.wasm.js','assets/models/mouth-clip-v1.onnx','assets/models/oral_model.onnx','assets/models/dental_model.onnx',
        'assets/patterns.json','assets/villages.json','assets/index.html','assets/assets/nurse/aarogyalogo.png',
        'assets/flutter_assets/assets/brand.png','assets/flutter_assets/assets/villages.json',
        'lib/arm64-v8a/libapp.so','lib/arm64-v8a/libflutter.so','lib/arm64-v8a/libonnxruntime.so','lib/x86_64/libapp.so')){
        if($zip.GetEntry($name).Length -lt 1){ throw "Missing APK entry $name" }
    }
    if($zip.Entries.FullName -match '(^|/)\.env($|\.)|\.(jks|keystore|pem)$'){ throw 'Unexpected configuration or key files in APK' }
    foreach($name in @('assets/assets/nurse/aarogyalogo.png','assets/flutter_assets/assets/brand.png','assets/villages.json','assets/flutter_assets/assets/villages.json')){
        $src = if ($name.EndsWith('png')) { "$PSScriptRoot\assets\brand.png" } else { "$PSScriptRoot\assets\villages.json" }
        $stream=$zip.GetEntry($name).Open()
        try { if ((Get-FileHash -InputStream $stream).Hash -ne (Get-FileHash $src).Hash) { throw "Stale asset $name" } }
        finally { $stream.Dispose() }
    }
} finally { $zip.Dispose() }
& "$tools\aapt.exe" dump badging $Apk | Select-String '^(package:|sdkVersion:|native-code:)' | ForEach-Object Line
Get-FileHash $Apk | Select-Object -ExpandProperty Hash
