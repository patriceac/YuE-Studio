param([string]$Programs, [string]$ISCC)
$ErrorActionPreference = 'Stop'
$repository = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$local = Join-Path $repository '.studio-local'
$stage = Join-Path $local 'build/Release'
$dist = Join-Path $local 'dist'
$env:DOTNET_CLI_HOME = $local
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_SKIP_FIRST_TIME_EXPERIENCE = '1'
$env:NUGET_PACKAGES = Join-Path $local 'nuget/packages'
$env:NUGET_HTTP_CACHE_PATH = Join-Path $local 'nuget/http-cache'
$env:NUGET_PLUGINS_CACHE_PATH = Join-Path $local 'nuget/plugins'
$env:TEMP = $env:TMP = [IO.Directory]::CreateDirectory((Join-Path $local 'tmp')).FullName
if (!$Programs) { $Programs = Join-Path $local 'phone-build' }
$packages = @(Get-ChildItem -LiteralPath $Programs -Filter '*.mlpackage' -Recurse -Directory -ErrorAction Stop)
if (!$packages.Count) { throw 'Download the iPhone synthesis programs workflow artifacts into .studio-local/phone-build first.' }
if (!$ISCC) {
    $inno = Get-Command ISCC.exe -ErrorAction SilentlyContinue
    $ISCC = if ($inno) { $inno.Source } else { Join-Path $env:LOCALAPPDATA 'Programs/Inno Setup 6/ISCC.exe' }
}
& dotnet publish (Join-Path $PSScriptRoot 'YuEStudio.csproj') -c Release -r win-x64 --self-contained true -o $stage
if ($LASTEXITCODE) { throw 'Release publish failed.' }
[IO.File]::Copy((Get-Command uv.exe -ErrorAction Stop).Source, (Join-Path $stage 'uv.exe'), $true)
$phone = [IO.Directory]::CreateDirectory((Join-Path $stage 'phone-programs')).FullName
foreach ($pkg in $packages) {
    if (!(Test-Path -LiteralPath (Join-Path $pkg.FullName 'Manifest.json'))) { throw "Incomplete package: $($pkg.FullName)" }
    Copy-Item -LiteralPath $pkg.FullName -Destination $phone -Recurse -Force
}
[IO.Directory]::CreateDirectory($dist) | Out-Null
& $ISCC "/DStage=$stage" "/O$dist" (Join-Path $PSScriptRoot 'installer.iss')
if ($LASTEXITCODE) { throw 'Installer build failed.' }
