param([ValidateSet("runtime","sheetsage","writer")][string]$Component="runtime", [string]$Models)
$ErrorActionPreference = 'Stop'
$root = $env:YUE_STUDIO_HOME
if (!$root) {
    $project = Get-Item -LiteralPath $PSScriptRoot
    while ($project -and !(Test-Path -LiteralPath (Join-Path $project.FullName 'tools/yue2_worker.py'))) { $project = $project.Parent }
    $root = if ($project) { Join-Path $project.FullName '.studio-local' } else { Join-Path $PSScriptRoot 'data' }
}
if (!$Models) { $Models = Join-Path $root 'models' }
$engine = Join-Path $PSScriptRoot 'engine'
if (!(Test-Path -LiteralPath $engine)) { $engine = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path }
$uv = Join-Path $PSScriptRoot 'uv.exe'
if (!(Test-Path -LiteralPath $uv)) { $uv = (Get-Command uv -ErrorAction Stop).Source }
$env:HF_HOME = $Models
$env:PYTHONUTF8 = '1'
$env:HF_HUB_DISABLE_TELEMETRY = '1'
$env:PYTHONPATH = Join-Path $engine 'src'
$env:UV_CACHE_DIR = Join-Path $root 'uv-cache'
$env:UV_PYTHON_INSTALL_DIR = Join-Path $root 'python'
$env:TEMP = $env:TMP = [IO.Directory]::CreateDirectory((Join-Path $root 'tmp')).FullName
$env:XDG_CACHE_HOME = Join-Path $root 'cache'
$env:TORCH_HOME = Join-Path $root 'cache/torch'
$probe = Join-Path $engine 'tools/windows_setup.py'
function Run([string]$Exe,[string[]]$Arguments) {
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Setup failed at $Exe (exit $LASTEXITCODE). See the log above." }
}
$runtime = Join-Path $root 'runtime/Scripts/python.exe'
if ($Component -eq 'runtime') {
    if (!(Test-Path $runtime)) { Run $uv @('venv','--python','3.12',(Join-Path $root 'runtime')) }
    Run $uv @('pip','install','--python',$runtime,'torch==2.10.0+cu128','--index-url','https://download.pytorch.org/whl/cu128')
    $requirements = Run $runtime @($probe,'requirements',(Join-Path $engine 'pyproject.toml'))
    Run $uv (@('pip','install','--python',$runtime,'zeroconf==0.148.0','espeakng-loader==0.2.4','praat-parselmouth==0.4.7','scipy==1.15.3') + @($requirements))
    Run $runtime @($probe,'gpu')
    Run $runtime @((Join-Path $engine 'tools/download_models.py'))
} elseif ($Component -eq 'sheetsage') {
    $sub = Join-Path $root 'sheetsage-runtime'
    $py = Join-Path $sub 'Scripts/python.exe'
    Run $runtime @((Join-Path $engine 'tools/download_models.py'),'m-a-p/SheetSage2')
    if (!(Test-Path $py)) { Run $uv @('venv','--python','3.11',$sub) }
    Run $uv @('pip','install','--python',$py,'torch==2.8.0+cpu','torchaudio==2.8.0+cpu','--index-url','https://download.pytorch.org/whl/cpu')
    $req = Run $runtime @($probe,'sheet-requirements')
    Run $uv @('pip','install','--python',$py,'-r',$req,'soundfile','imageio-ffmpeg==0.8.2')
} else {
    Run $runtime @((Join-Path $engine 'tools/studio_assist.py'),'download')
}
[IO.Directory]::CreateDirectory($Models) | Out-Null
[IO.File]::WriteAllText((Join-Path $Models ".studio-$Component-v1"), 'ready')
Write-Output "Installed $Component"
