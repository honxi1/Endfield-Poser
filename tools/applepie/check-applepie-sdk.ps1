# Verify only the public SDK, independently of any VR plugin or Manager build.
[CmdletBinding()]
param([string]$SdkPath = (Join-Path $PSScriptRoot '..\..\build\applepie-framework\sdk'))
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$lock = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'applepie-sdk.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$headers = @($lock.headers.PSObject.Properties)
if ($headers.Count -eq 0 -or -not $lock.headers.'applepie_client.h') { throw 'Empty Applepie SDK lock.' }
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$sha = [Security.Cryptography.SHA256]::Create()
try {
    foreach ($header in $headers) {
        if ($header.Name -notmatch '^applepie[a-z0-9_]*\.h$') { throw 'Invalid Applepie SDK header name.' }
        $file = Join-Path $SdkPath $header.Name
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) {
            throw "Missing $file. See $($lock.repository)/tree/$($lock.commit)/sdk"
        }
        # The GitHub sources use LF. Git for Windows can check them out as CRLF.
        $data = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $file).ProviderPath)
        $lf = $utf8.GetString($data).Replace([string][char]13 + [char]10, [string][char]10)
        $actual = [BitConverter]::ToString($sha.ComputeHash($utf8.GetBytes($lf))).Replace('-', '')
        if ($actual -ne $header.Value) { throw "Applepie SDK hash mismatch: $file" }
    }
} finally {
    $sha.Dispose()
}
Write-Host "Applepie Manager $($lock.version) / ABI $($lock.abi): $($headers.Count) SDK headers verified."
