# Set only Astrolabe's version. Keep dependencies, file layout and line endings intact.
# ASCII only for Windows PowerShell 5.1.
param([string]$Version)
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($Version)) {
    Write-Host "VERSION empty -> keep current version, build only."
    exit 0
}
if ($Version -cnotmatch '\A(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z') {
    throw 'Expected a numeric release version (major.minor.patch).'
}

$utf8 = New-Object System.Text.UTF8Encoding($false, $true)
$original = @{}
$pending = @{}
function Set-AstrolabeVersionField([string]$RelativePath, [string]$Pattern) {
    $file = Join-Path $PSScriptRoot $RelativePath
    if (!$original.ContainsKey($file)) {
        $original[$file] = [IO.File]::ReadAllText($file, $utf8)
        $pending[$file] = $original[$file]
    }
    $fields = [regex]::Matches($pending[$file], $Pattern)
    if ($fields.Count -ne 1) { throw "Missing or ambiguous version field in $RelativePath" }
    $field = $fields[0].Groups['version']
    $pending[$file] = $pending[$file].Remove($field.Index, $field.Length).Insert($field.Index, $Version)
}

# Match the root version and the "" entry in npm's packages table separately.
$jsonField = '(?m)^  "version"\s*:\s*"(?<version>[^"]+)"'
Set-AstrolabeVersionField 'package.json' $jsonField
Set-AstrolabeVersionField 'package-lock.json' $jsonField
Set-AstrolabeVersionField 'package-lock.json' '(?ms)^  "packages"\s*:\s*\{\s*""\s*:\s*\{[^{}]*?^      "version"\s*:\s*"(?<version>[^"]+)"'
Set-AstrolabeVersionField 'src-tauri\tauri.conf.json' $jsonField
Set-AstrolabeVersionField 'src-tauri\Cargo.toml' '(?ms)^\[package\][^\[]*?^version\s*=\s*"(?<version>[^"]+)"'
Set-AstrolabeVersionField 'src-tauri\Cargo.lock' '(?m)^\[\[package\]\]\s+name = "astrolabe"\s+version = "(?<version>[^"]+)"(?!\s+source = )'

# Validate all fields before the first write. Restore prior writes on error.
$changed = @()
try {
    foreach ($file in $pending.Keys) {
        if ($original[$file] -ceq $pending[$file]) { continue }
        [IO.File]::WriteAllText($file, $pending[$file], $utf8)
        $changed += $file
    }
} catch {
    foreach ($file in $changed) { [IO.File]::WriteAllText($file, $original[$file], $utf8) }
    throw
}
Write-Host "Astrolabe version $Version ($($changed.Count) files updated)"
