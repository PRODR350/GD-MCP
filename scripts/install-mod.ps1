<#
.SYNOPSIS
    Installs the GD MCP Bridge Geode mod (.geode) into Geometry Dash.

.DESCRIPTION
    Source of the .geode, in this order:
      -GeodeFile <path>          a local file
      latest GitHub release      (gh release download)
      latest successful CI build (gh run download, artifact "gd-mcp-mod")
    Destination: <Geometry Dash>\geode\mods. The game folder is found from Steam (registry + libraryfolders.vdf)
    unless -GdPath is given. Close the game before installing (Geode loads mods at startup).

.EXAMPLE
    ./scripts/install-mod.ps1
    ./scripts/install-mod.ps1 -GdPath "D:\Games\Geometry Dash"
    ./scripts/install-mod.ps1 -FromCI
#>
param(
    [string]$GdPath,
    [string]$GeodeFile,
    [string]$Repo = "PRODR350/GD-MCP",
    [switch]$FromCI
)

$ErrorActionPreference = "Stop"

function Find-GeometryDash {
    $candidates = @()
    $steam = $null
    foreach ($key in @("HKCU:\Software\Valve\Steam", "HKLM:\SOFTWARE\WOW6432Node\Valve\Steam", "HKLM:\SOFTWARE\Valve\Steam")) {
        try {
            $item = Get-ItemProperty -Path $key -ErrorAction Stop
            if ($item.SteamPath) { $steam = $item.SteamPath; break }
            if ($item.InstallPath) { $steam = $item.InstallPath; break }
        } catch {}
    }
    if ($steam) {
        $steam = $steam -replace "/", "\"
        $candidates += Join-Path $steam "steamapps\common\Geometry Dash"
        $vdf = Join-Path $steam "steamapps\libraryfolders.vdf"
        if (Test-Path $vdf) {
            foreach ($m in [regex]::Matches((Get-Content $vdf -Raw), '"path"\s+"([^"]+)"')) {
                $lib = $m.Groups[1].Value -replace "\\\\", "\"
                $candidates += Join-Path $lib "steamapps\common\Geometry Dash"
            }
        }
    }
    $candidates += "C:\Program Files (x86)\Steam\steamapps\common\Geometry Dash"
    foreach ($c in $candidates) {
        if (Test-Path (Join-Path $c "GeometryDash.exe")) { return $c }
    }
    return $null
}

if (-not $GdPath) { $GdPath = Find-GeometryDash }
if (-not $GdPath -or -not (Test-Path (Join-Path $GdPath "GeometryDash.exe"))) {
    throw "Geometry Dash not found. Pass -GdPath '<folder containing GeometryDash.exe>'."
}
$mods = Join-Path $GdPath "geode\mods"
if (-not (Test-Path (Join-Path $GdPath "geode"))) {
    throw "Geode is not installed in '$GdPath'. Install it first from https://geode-sdk.org (then start the game once)."
}
New-Item -ItemType Directory -Force -Path $mods | Out-Null

if (-not $GeodeFile) {
    if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
        throw "GitHub CLI (gh) is required to download the mod. Install it (winget install GitHub.cli) or pass -GeodeFile."
    }
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("gd-mcp-" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmp | Out-Null
    $got = $false
    if (-not $FromCI) {
        gh release download --repo $Repo --pattern "*.geode" --dir $tmp --clobber 2>$null
        $got = ($LASTEXITCODE -eq 0) -and (Get-ChildItem $tmp -Filter *.geode | Select-Object -First 1)
        if ($got) { Write-Host "Downloaded the latest release of $Repo" }
    }
    if (-not $got) {
        $runId = gh run list --repo $Repo --workflow build-mod.yml --status success --limit 1 --json databaseId --jq ".[0].databaseId"
        if (-not $runId) { throw "No successful build of the mod found on $Repo (Actions > Build Geode mod)." }
        gh run download $runId --repo $Repo --name gd-mcp-mod --dir $tmp
        if ($LASTEXITCODE -ne 0) { throw "Could not download the CI artifact of run $runId." }
        Write-Host "Downloaded the CI build of run $runId"
    }
    $file = Get-ChildItem $tmp -Recurse -Filter *.geode | Select-Object -First 1
    if (-not $file) { throw "The download contained no .geode file." }
    $GeodeFile = $file.FullName
}

if (Get-Process -Name GeometryDash -ErrorAction SilentlyContinue) {
    Write-Warning "Geometry Dash is running: restart it after the install to load the new mod version."
}
$dest = Join-Path $mods "prodr.gd-mcp.geode"
Copy-Item -Path $GeodeFile -Destination $dest -Force
Write-Host "Installed $dest"
