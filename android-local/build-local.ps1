$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:VITE_API_BASE_URL = 'https://aarogya-drishti-api.onrender.com'
$env:VITE_DRISHTI_BUILD = "1.3.2 ($(git rev-parse --short HEAD))"
$gradle = (Get-ChildItem "$env:USERPROFILE\.gradle\wrapper\dists\gradle-8.14.3-all" -Recurse -Filter gradle.bat | Select-Object -First 1).FullName
$models = '../AAROGYA_DRISHTI/.git/oral-learning/patterns.json'
if (!(Test-Path $models)) { throw 'Missing locally trained classifiers' }
New-Item -Type Directory android-local/app/local-data -Force | Out-Null
Copy-Item -LiteralPath $models -Destination android-local/app/local-data/patterns.json
node --import tsx --input-type=module -e "import {villageDirectory} from './server/src/modules/reference/villageDirectory.ts'; import {writeFileSync} from 'node:fs'; const data=villageDirectory().flatMap(m=>m.villages.map(v=>[v.name,v.nameTe,m.name,m.nameTe,m.nameHi,v.pincode,v.postOffice]));writeFileSync('android-local/app/local-data/villages.json',JSON.stringify(data))"
if ($LASTEXITCODE) { throw 'Village directory export failed' }
Set-Location client
npm run build
if ($LASTEXITCODE) { throw 'Client compilation failed' }
Set-Location ../android-local
& $gradle :app:assembleRelease --console=plain
if ($LASTEXITCODE) { throw 'Android compilation failed' }
& "$env:ANDROID_HOME\build-tools\35.0.0\apksigner.bat" verify --verbose app/build/render132/outputs/apk/release/app-release.apk
if ($LASTEXITCODE) { throw 'Signature verification failed' }
