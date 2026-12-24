# Build a new web image that keeps the previous release's hashed /_next/static files.
# Usage: scripts/p13-docker/build-release.ps1 -NewTag <tag> -Previous <image-tag-or-container-name> [-ExtraArgs @('--build-arg','NEXT_PUBLIC_APP_VERSION=1.2.3')]
param(
  [Parameter(Mandatory = $true)][string]$NewTag,
  [Parameter(Mandatory = $true)][string]$Previous,
  [string[]]$ExtraArgs = @()
)
$ErrorActionPreference = 'Continue'
$fromContainer = & docker container inspect --format '{{.Config.Image}}' $Previous 2>&1 | Where-Object { $_ -is [string] }
if ($LASTEXITCODE -eq 0 -and $fromContainer) { $Previous = $fromContainer.Trim(); Write-Host "previous image resolved from container: $Previous" }
& docker image inspect $Previous *> $null

if ($LASTEXITCODE -ne 0) { throw "previous image not found locally: $Previous" }
Set-Location (Join-Path $PSScriptRoot '..\..')
$env:DOCKER_BUILDKIT = '1'
& docker build --build-arg "PREVIOUS_IMAGE=$Previous" -t $NewTag @ExtraArgs .
exit $LASTEXITCODE
