# SPDX-License-Identifier: AGPL-3.0-only
# Build the x64 Applepie desktop plugin from the release source tree.
[CmdletBinding()]
param([string]$SdkPackages)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).ProviderPath
Set-Location -LiteralPath $root
if (!$SdkPackages) { $SdkPackages = Join-Path $root 'deps' }
& (Join-Path $PSScriptRoot 'applepie\check-applepie-sdk.ps1')
$DesktopOnly = $true
$EnableXxmiBridge = $false
$EnableLayeredOverlay = 0

# ---- 1) Locate MSVC toolchain (vcvars64.bat) ----
# Probe the usual install roots first (any edition / any VS version folder,
# including Insiders + BuildTools), then fall back to vswhere.
$vcvars = $null
$vsRoots = @(
  'C:\Program Files\Microsoft Visual Studio',
  'C:\Program Files (x86)\Microsoft Visual Studio'
)
foreach ($vsRoot in $vsRoots) {
  if (-not (Test-Path $vsRoot)) { continue }
  $hit = Get-ChildItem -Path (Join-Path $vsRoot '*\*\VC\Auxiliary\Build\vcvars64.bat') -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending | Select-Object -First 1
  if ($hit) { $vcvars = $hit.FullName; break }
}
if (-not $vcvars) {
  $vswhere = 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
  if (Test-Path $vswhere) {
    $vsDir = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if ($vsDir) {
      $candidate = Join-Path $vsDir 'VC\Auxiliary\Build\vcvars64.bat'
      if (Test-Path $candidate) { $vcvars = $candidate }
    }
  }
}
if (-not $vcvars) { throw "vcvars64.bat not found (Visual Studio C++ tools missing?)" }
Write-Host "Using $vcvars"
$vcRoot = Split-Path (Split-Path (Split-Path $vcvars -Parent) -Parent) -Parent
$vcVersion = (Get-Content (Join-Path $vcRoot 'Auxiliary\Build\Microsoft.VCToolsVersion.default.txt') -Raw).Trim()
$vcToolsDir = Join-Path $vcRoot ('Tools\MSVC\' + $vcVersion)
$compiler = Join-Path $vcToolsDir 'bin\Hostx64\x64\cl.exe'
if (-not (Test-Path -LiteralPath $compiler)) { throw "x64 compiler not found: $compiler" }


# ---- 2) Prefer installed Windows SDK; retain the NuGet fallback ----
$sdkRoot = 'C:\Program Files (x86)\Windows Kits\10'
$sdkVerDir = Get-ChildItem (Join-Path $sdkRoot 'Include') -Directory -ErrorAction SilentlyContinue |
  Where-Object { (Test-Path (Join-Path $_.FullName 'um\Windows.h')) -and (Test-Path (Join-Path $sdkRoot ('Lib\' + $_.Name + '\um\x64\kernel32.lib'))) } |
  Sort-Object Name -Descending | Select-Object -First 1
if ($sdkVerDir) {
  $sdkLibDirUm = Join-Path $sdkRoot ('Lib\' + $sdkVerDir.Name + '\um\x64')
  $sdkLibDirUcrt = Join-Path $sdkRoot ('Lib\' + $sdkVerDir.Name + '\ucrt\x64')
} else {
  $sdkVerDir = Get-ChildItem (Join-Path $SdkPackages 'winsdk\c\Include') -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
  $sdkLibDirUm = Join-Path $SdkPackages 'winsdkcpp\c\um\x64'
  $sdkLibDirUcrt = Join-Path $SdkPackages 'winsdkcpp\c\ucrt\x64'
}
if (-not $sdkVerDir) { throw 'Windows SDK not found; install the C++ Windows SDK component or run tools\setup_winsdk.ps1.' }
$sdkInc = @((Join-Path $sdkVerDir.FullName 'um'),(Join-Path $sdkVerDir.FullName 'shared'),(Join-Path $sdkVerDir.FullName 'ucrt'),(Join-Path $sdkVerDir.FullName 'winrt'))
foreach ($sdkPath in @($sdkInc) + @($sdkLibDirUm,$sdkLibDirUcrt)) { if (-not (Test-Path -LiteralPath $sdkPath)) { throw "Missing SDK path: $sdkPath" } }
$env:INCLUDE = (Join-Path $vcToolsDir 'include') + ';' + ($sdkInc -join ';')
$env:LIB = (Join-Path $vcToolsDir 'lib\x64') + ';' + $sdkLibDirUm + ';' + $sdkLibDirUcrt
$sdkBin = Join-Path $sdkRoot ('bin\' + $sdkVerDir.Name + '\x64')
if (-not (Test-Path (Join-Path $sdkBin 'rc.exe'))) {
  $sdkBin = Join-Path $SdkPackages ('winsdk\c\bin\' + $sdkVerDir.Name + '\x64')
}
$env:PATH = (Split-Path $compiler -Parent) + ';' + $sdkBin + ';' + $env:PATH

New-Item -ItemType Directory -Force -Path 'build\tests' | Out-Null
New-Item -ItemType Directory -Force -Path 'build\obj' | Out-Null

$sdkIncFlags = ($sdkInc | ForEach-Object { '/I "' + $_ + '"' }) -join ' '
$sdkLibFlags = '/LIBPATH:"' + $sdkLibDirUm + '" /LIBPATH:"' + $sdkLibDirUcrt + '"'

$common = "/nologo /std:c++17 /O2 /bigobj /Gy /Gw /MD /EHa /utf-8 /Fo:build\obj\ /D_CRT_SECURE_NO_WARNINGS /DWIN32_LEAN_AND_MEAN /DIMGUI_DEFINE_MATH_OPERATORS /D_DISABLE_CONSTEXPR_MUTEX_CONSTRUCTOR $sdkIncFlags"
if ($DesktopOnly) { $common += ' /DPOSER_DESKTOP_ONLY' }
$bridgeFeature = if ($EnableXxmiBridge) { 1 } else { 0 }
$inc    = '/DPOSER_ENABLE_XXMI_BRIDGE=' + $bridgeFeature + ' /DBROTLI_STATIC /I deps\brotli\c\include /I deps /I deps\imgui /I deps\imguizmo /I deps\minhook_lib\include /I deps\json /I src'

function Invoke-NativeTool([string]$Executable, [string]$Arguments) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $Executable
  $info.Arguments = $Arguments
  $info.WorkingDirectory = (Get-Location).Path
  $info.UseShellExecute = $false
  $process = [System.Diagnostics.Process]::Start($info)
  $process.WaitForExit()
  $exitCode = $process.ExitCode
  $process.Dispose()
  if ($exitCode -ne 0) { throw "$Executable failed ($exitCode)" }
}
function Invoke-Cl([string]$CompileArgs) {
  Invoke-NativeTool $compiler $CompileArgs
}

# Build the shared queue exactly once. Its public headers do not need src/ or the game SDK.
$coreLib = 'build\obj\poser_core.lib'

Write-Host '=== Building Poser Core ==='
Invoke-Cl "$common /c /I core\include core\src\game_tasks.cpp"
Invoke-NativeTool (Join-Path (Split-Path $compiler -Parent) 'lib.exe') "/nologo /OUT:$coreLib build\obj\game_tasks.obj"

Write-Host '=== Preparing embedded clothing resources ==='
Invoke-Cl "$common $inc src\build\cloth_resources.cpp /Fe:build\cloth_resources.exe /link $sdkLibFlags"
& '.\build\cloth_resources.exe' --repo $root --pack
if ($LASTEXITCODE -ne 0) { throw 'Clothing resource packing failed' }
New-Item -ItemType Directory -Force -Path 'build\obj\brotli' | Out-Null
$decoderSources = @(Get-ChildItem -LiteralPath 'deps\brotli\c\common','deps\brotli\c\dec' -Filter '*.c' -File)
foreach ($file in $decoderSources) {
  Invoke-Cl ('/nologo /O2 /MD /c /TC /DBROTLI_STATIC /I deps\brotli\c\include /Fo:build\obj\brotli\' + $file.BaseName + '.obj "' + $file.FullName + '"')
}
$decoderObjects = (Get-ChildItem -LiteralPath 'build\obj\brotli' -Filter '*.obj' -File | ForEach-Object { '"' + $_.FullName + '"' }) -join ' '
Invoke-NativeTool (Join-Path (Split-Path $compiler -Parent) 'lib.exe') ('/nologo /OUT:build\obj\cloth_decoder.lib ' + $decoderObjects)

New-Item -ItemType Directory -Force -Path 'build\obj\deflate' | Out-Null
$deflateSources = @('deflate_compress', 'zlib_compress', 'adler32', 'utils', 'x86/cpu_features', 'arm/cpu_features')
$deflateObjects = foreach ($source in $deflateSources) {
  $object = 'build\obj\deflate\' + $source.Replace('/', '_') + '.obj'
  Invoke-Cl ('/nologo /O2 /MD /c /TC /std:c11 /Fo:"' + $object + '" "deps\libdeflate\lib\' + $source + '.c"') | Out-Host
  $object
}
& lib /nologo /OUT:build\obj\recording_deflate.lib $deflateObjects
if ($LASTEXITCODE -ne 0) { throw 'Recording compression library failed' }

Write-Host '=== Compiling version resource ==='
# cl 不处理 .rc；必须先用 rc.exe 编成 .res，再交给链接器
# （Applepie Manager 用 GetFileVersionInfoA 读它显示插件版本）
$rcCmdLine = "/nologo /DPOSER_ENABLE_LAYERED_OVERLAY=$EnableLayeredOverlay /I src /fo build\obj\poser.res src\poser.rc"
# rc.exe 会按"输出 vs .rc 文件"的时间戳做增量判断，而版本号在 version.h 里——
# 只改 version.h 时它不会重编，导致 DLL 版本号停在旧值。先删掉旧 .res 强制重编。
$versionResource = [IO.Path]::GetFullPath((Join-Path $root 'build\obj\poser.res'))
[IO.File]::Delete($versionResource)
if ([IO.File]::Exists($versionResource)) { throw 'Old version/resource object could not be removed.' }
Write-Host ('Resource compiler: ' + (Join-Path $sdkBin 'rc.exe'))
Invoke-NativeTool (Join-Path $sdkBin 'rc.exe') $rcCmdLine

if (-not (Test-Path 'build\obj\poser.res')) {
  throw "rc reported success but build\obj\poser.res is missing"
}

Write-Host '=== Building poser.dll ==='

$poserOutput = 'build\poser-aph\plugin'
New-Item -ItemType Directory -Force -Path $poserOutput | Out-Null
$applepieArgs = '/DPOSER_APPLEPIE /I build\applepie-framework\sdk'
$poserHookLibrary = ''

# Release builds must not embed the builder's absolute paths in CRT assertions.
# Keep assertions enabled in the SDK contract test below.
$poserArgs = "$common /DNDEBUG /DAPPLEPIE_PLUGIN_IMPL /DPOSER_ENABLE_LAYERED_OVERLAY=$EnableLayeredOverlay $inc $applepieArgs /LD " +
  "src\poser.cpp src\core\web_server.cpp $coreLib " +
  'build\obj\poser.res build\obj\cloth_decoder.lib build\obj\recording_deflate.lib ' +
  'deps\imgui\imgui.cpp deps\imgui\imgui_draw.cpp deps\imgui\imgui_tables.cpp deps\imgui\imgui_widgets.cpp ' +
  'deps\imgui\imgui_impl_dx11.cpp deps\imgui\imgui_impl_win32.cpp deps\imguizmo\ImGuizmo.cpp ' +
  "/Fe:$poserOutput\poser.dll " +
  "/link /NODEFAULTLIB:LIBCMT /MAP:$poserOutput\poser.map $sdkLibFlags d3d11.lib dxgi.lib d3dcompiler.lib dwmapi.lib ole32.lib $poserHookLibrary"
Invoke-Cl $poserArgs
& '.\build\cloth_resources.exe' --repo $root --dll (Join-Path $root "$poserOutput\poser.dll")
if ($LASTEXITCODE -ne 0) { throw 'Embedded clothing resource verification failed' }

Invoke-Cl "$common /I build\applepie-framework\sdk /I src tools\applepie\test-applepie.cpp /Fe:build\tests\test_applepie.exe /link $sdkLibFlags"
& '.\build\tests\test_applepie.exe' (Resolve-Path -LiteralPath "$poserOutput\poser.dll").ProviderPath
if ($LASTEXITCODE -ne 0) { throw 'Applepie plugin contract verification failed' }

Write-Host "EFPoser desktop verified: $poserOutput\poser.dll"
