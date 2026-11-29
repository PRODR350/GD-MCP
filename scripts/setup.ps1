<#
.SYNOPSIS
    One-shot setup: builds the MCP server, installs the Geode mod and registers the server in Claude Code.

.EXAMPLE
    ./scripts/setup.ps1
    ./scripts/setup.ps1 -SkipMod
    ./scripts/setup.ps1 -Port 47900 -Token "my-secret"
#>
param(
    [switch]$SkipMod,
    [switch]$SkipClaude,
    [string]$GdPath,
    [int]$Port = 47821,
    [string]$Token = "",
    [ValidateSet("user", "project", "local")]
    [string]$Scope = "user"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$server = Join-Path $root "mcp-server"

# 1. Node.js >= 22
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js 22+ is required (winget install OpenJS.NodeJS.LTS)."
}
$major = [int]((node -v).TrimStart("v").Split(".")[0])
if ($major -lt 22) { throw "Node.js 22+ is required (found $(node -v))." }

# 2. Build the MCP server
Push-Location $server
try {
    npm ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "build failed" }
    npm test
    if ($LASTEXITCODE -ne 0) { throw "tests failed" }
} finally {
    Pop-Location
}
$entry = Join-Path $server "dist\index.js"
Write-Host "MCP server built: $entry"

# 3. Geode mod
if (-not $SkipMod) {
    $modArgs = @{}
    if ($GdPath) { $modArgs.GdPath = $GdPath }
    & (Join-Path $PSScriptRoot "install-mod.ps1") @modArgs
}

# 4. Claude Code registration
if (-not $SkipClaude) {
    if (Get-Command claude -ErrorAction SilentlyContinue) {
        claude mcp remove geometry-dash --scope $Scope 2>$null | Out-Null
        $envArgs = @("-e", "GD_MCP_PORT=$Port")
        if ($Token) { $envArgs += @("-e", "GD_MCP_TOKEN=$Token") }
        claude mcp add geometry-dash --scope $Scope @envArgs -- node $entry
        if ($LASTEXITCODE -ne 0) { throw "claude mcp add failed" }
        Write-Host "Registered MCP server 'geometry-dash' in Claude Code ($Scope scope)."
    } else {
        Write-Warning "Claude Code CLI not found. Add this to your MCP config manually:"
        $cfg = @{ mcpServers = @{ "geometry-dash" = @{ command = "node"; args = @($entry); env = @{ GD_MCP_PORT = "$Port" } } } }
        $cfg | ConvertTo-Json -Depth 5 | Write-Host
    }
}

Write-Host ""
Write-Host "Done. Start Geometry Dash, open a level in the editor, then ask Claude: 'gd_status'." -ForegroundColor Green
