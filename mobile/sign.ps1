# Keep this per-user signing identity for future app updates.
param([switch]$Prepare)
$ErrorActionPreference = "Stop"
$signing = Join-Path $env:LOCALAPPDATA 'NIVO-Stock-Signing'
New-Item -ItemType Directory -Path $signing -Force | Out-Null
$key = Join-Path $signing 'stock.p12'
$secret = Join-Path $signing 'password.dpapi'
$inputApk = Join-Path $PSScriptRoot 'android\app\build\outputs\apk\release\app-release-unsigned.apk'
$release = Join-Path (Split-Path $PSScriptRoot -Parent) 'release'
$outputApk = Join-Path $release 'NIVO-Stock.apk'
$signer = Join-Path $env:ANDROID_HOME 'build-tools\35.0.0\apksigner.bat'
if (!$Prepare -and (!(Test-Path $secret) -or !(Test-Path $key))) {
    throw 'Restore the original signing files. Only use -Prepare for a new signing identity.'
}
if (!(Test-Path $secret)) {
    if (Test-Path $key) { throw "Restore the original password before signing." }
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes)
    $rng.Dispose()
    $password = ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force
    ConvertFrom-SecureString $password | Set-Content -LiteralPath $secret -Encoding ASCII
}
$secured = Get-Content -LiteralPath $secret | ConvertTo-SecureString
$env:NIVO_STOREPASS = [Net.NetworkCredential]::new('', $secured).Password
try {
    if (!(Test-Path $key)) {
        & "$env:JAVA_HOME\bin\keytool.exe" -genkeypair -keystore $key -storetype PKCS12 -storepass:env NIVO_STOREPASS -alias nivostock -keyalg RSA -keysize 3072 -validity 11000 -dname "CN=NIVO Stock"
        if ($LASTEXITCODE) { throw 'Key generation failed' }
    }
    if ($Prepare) { return }
    New-Item -ItemType Directory -Path $release -Force | Out-Null
    & $signer sign --ks $key --ks-key-alias nivostock --ks-pass env:NIVO_STOREPASS --v4-signing-enabled false --out $outputApk $inputApk
    if ($LASTEXITCODE) { throw 'Signing failed' }
    & $signer verify --verbose --print-certs $outputApk
    if ($LASTEXITCODE) { throw 'Invalid APK signature' }
} finally {
    Remove-Item Env:NIVO_STOREPASS -ErrorAction SilentlyContinue
}
