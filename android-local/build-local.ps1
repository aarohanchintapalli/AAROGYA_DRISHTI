$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:VITE_API_BASE_URL = 'https://aarogya-drishti-api.onrender.com'
$env:VITE_DRISHTI_BUILD = "1.3.5 ($(git rev-parse --short HEAD))"
$gradle = (Get-ChildItem "$env:USERPROFILE\.gradle\wrapper\dists\gradle-8.14.3-all" -Recurse -Filter gradle.bat | Select-Object -First 1).FullName
$models = '../AAROGYA_DRISHTI/.git/oral-learning/patterns.json'
if (!(Test-Path $models)) { throw 'Missing locally trained classifiers' }
New-Item -Type Directory android-local/app/local-data -Force | Out-Null
function Get-DrishtiVerifiedAsset([string]$Name, [string]$Url, [string]$Sha) {
    $file = Join-Path 'android-local/app/local-data' $Name
    if ((Test-Path -LiteralPath $file) -and ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $Sha)) { return }
    $download = "$file.part"
    curl.exe --fail --silent --show-error --location --retry 3 --proto '=https' --output $download $Url
    if ($LASTEXITCODE -or ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -ne $Sha)) {
        throw "Unable to verify $Name"
    }
    Move-Item -LiteralPath $download -Destination $file -Force
}
Get-DrishtiVerifiedAsset 'vosk-model-small-en-us-0.15.zip' 'https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip' '30F26242C4EB449F948E42CB302DD7A686CB29A3423A8367F99FF41780942498'
Get-DrishtiVerifiedAsset 'LICENSE-vosk.txt' 'https://www.apache.org/licenses/LICENSE-2.0.txt' 'CFC7749B96F63BD31C3C42B5C471BF756814053E847C10F3EB003417BC523D30'
Copy-Item -LiteralPath $models -Destination android-local/app/local-data/patterns.json
node --import tsx --input-type=module -e "import {villageDirectory} from './server/src/modules/reference/villageDirectory.ts'; import {writeFileSync} from 'node:fs'; const data=villageDirectory().flatMap(m=>m.villages.map(v=>[v.name,v.nameTe,m.name,m.nameTe,m.nameHi,v.pincode,v.postOffice]));writeFileSync('android-local/app/local-data/villages.json',JSON.stringify(data))"
if ($LASTEXITCODE) { throw 'Village directory export failed' }
if (!(Test-Path android-local/ocr/node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz) -or !(Test-Path android-local/ocr/node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js)) {
    npm ci --prefix android-local/ocr --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE) { throw 'Failed to install the pinned card reader assets' }
}
Set-Location client
npm run build
if ($LASTEXITCODE) { throw 'Client compilation failed' }
Set-Location ../android-local
& $gradle :app:assembleRelease --console=plain
if ($LASTEXITCODE) { throw 'Android compilation failed' }
& "$env:ANDROID_HOME\build-tools\35.0.0\apksigner.bat" verify --verbose app/build/render133/outputs/apk/release/app-release.apk
if ($LASTEXITCODE) { throw 'Signature verification failed' }
