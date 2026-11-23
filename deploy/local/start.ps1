<#
.SYNOPSIS
Starts the local stack, with academic revision on the fastest device this machine has.

.DESCRIPTION
Run it from anywhere; it finds the repository from its own location.

- NVIDIA GPU: academic revision runs in Compose (the "revision" profile) with
  compose.gpu.yaml, so its LLM uses CUDA and Docker restarts it with the stack.
- AMD or Intel GPU: Docker cannot use these, so the Windows bundle runs on the
  host with Vulkan (--gpu-layers 99) and the gateway reaches it through
  host.docker.internal. Run this script again after a reboot to start it.
- No bundle: the stack starts without academic revision; its routes answer 503.

The script sets COMPOSE_PROFILES and REVISION_URL for this run itself, so leave
them out of deploy/local/.env.

.EXAMPLE
powershell -ExecutionPolicy Bypass -File deploy\local\start.ps1 -Build

.EXAMPLE
powershell -ExecutionPolicy Bypass -File deploy\local\start.ps1 -DryRun
#>
param(
    # Rebuild the images, as after pulling new code.
    [switch]$Build,
    # Where academic revision runs; auto chooses from the GPU.
    [ValidateSet('auto', 'nvidia', 'host', 'none')]
    [string]$Revision = 'auto',
    # Print what would run without starting anything.
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$bundle = Join-Path $root 'models\academic-revision'
$zip = Join-Path $root 'models\academic-revision-windows-x64.zip'
$envFile = Join-Path $PSScriptRoot '.env'
$compose = @('compose', '--env-file', $envFile, '-f', (Join-Path $PSScriptRoot 'compose.yaml'))

function Write-Step([string]$Text) { Write-Host "==> $Text" -ForegroundColor Cyan }

if (-not (Test-Path $envFile)) {
    throw "Missing $envFile. Copy deploy\local\.env.example to .env first; see deploy\local\README.md."
}

# The bundle is not in Git. Extract it once when only its ZIP is there.
if (-not (Test-Path (Join-Path $bundle 'run.ps1')) -and (Test-Path $zip)) {
    Write-Step 'Extracting the academic revision bundle (about 10 GB, only once)'
    if (-not $DryRun) {
        tar.exe -xf $zip -C (Join-Path $root 'models')
        if ($LASTEXITCODE -ne 0) { throw 'Extracting the academic revision bundle failed' }
    }
}
$hasBundle = Test-Path (Join-Path $bundle 'run.ps1')

if ($Revision -eq 'auto') {
    if (-not $hasBundle) {
        $Revision = 'none'
    } else {
        $gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name })
        if ($gpus -match 'NVIDIA') { $Revision = 'nvidia' } else { $Revision = 'host' }
        Write-Step ("GPU: {0} -> academic revision on '{1}'" -f ($gpus -join ', '), $Revision)
    }
}
if ($Revision -ne 'none' -and -not $hasBundle) {
    throw "Academic revision needs the bundle in $bundle; see deploy\local\README.md."
}

switch ($Revision) {
    'nvidia' {
        $env:COMPOSE_PROFILES = 'revision'
        $env:REVISION_URL = 'http://revision-service:8100'
        $compose += @('-f', (Join-Path $PSScriptRoot 'compose.gpu.yaml'))
    }
    'host' {
        $env:REVISION_URL = 'http://host.docker.internal:8100'
        $running = $false
        try {
            Invoke-WebRequest 'http://127.0.0.1:8100/healthz' -UseBasicParsing -TimeoutSec 3 | Out-Null
            $running = $true
        } catch { }
        if ($running) {
            Write-Step 'Academic revision is already running on the host'
        } else {
            Write-Step 'Starting academic revision on the host with Vulkan (--gpu-layers 99)'
            if (-not $DryRun) {
                $logs = Join-Path $bundle 'data'
                New-Item -ItemType Directory -Force $logs | Out-Null
                # cmd writes the logs. Start-Process's own redirection would pass this
                # script's output handles on to the service, and a caller reading
                # that output would then wait for as long as the service runs.
                $launch = 'powershell -NoProfile -ExecutionPolicy Bypass -File "{0}" --gpu-layers 99 > "{1}" 2> "{2}"' -f `
                    (Join-Path $bundle 'run.ps1'), (Join-Path $logs 'service.out.log'), (Join-Path $logs 'service.err.log')
                Start-Process cmd.exe -WindowStyle Hidden -WorkingDirectory $root -ArgumentList "/d /s /c `"$launch`""
            }
        }
    }
    'none' {
        Write-Warning 'No academic revision bundle: the stack starts without it, and its routes answer 503.'
    }
}

$up = $compose + @('up', '-d')
if ($Build) { $up += '--build' }
Write-Step ("docker " + ($up -join ' '))
if ($Revision -eq 'nvidia') { Write-Step 'with COMPOSE_PROFILES=revision REVISION_URL=http://revision-service:8100' }
if ($Revision -eq 'host') { Write-Step 'with REVISION_URL=http://host.docker.internal:8100' }
if ($DryRun) { return }

& docker @up
if ($LASTEXITCODE -ne 0) { throw 'docker compose up failed' }
if ($Revision -eq 'none') { return }

Write-Step 'Waiting for academic revision to load its models (a minute or two)'
$ready = $false
for ($i = 0; $i -lt 120 -and -not $ready; $i++) {
    if ($Revision -eq 'host') {
        try { $ready = [bool](Invoke-RestMethod 'http://127.0.0.1:8100/readyz' -TimeoutSec 3).ready } catch { }
    } else {
        $ready = (& docker @($compose + @('ps', 'revision-service', '--format', '{{.Health}}'))) -eq 'healthy'
    }
    if (-not $ready) { Start-Sleep -Seconds 5 }
}
if (-not $ready) { throw 'Academic revision did not become ready in 10 minutes; see deploy\local\README.md.' }

# What the gateway itself sees, which is what the web app gets.
Write-Step 'Academic revision as the gateway reaches it:'
& docker @($compose + @('exec', '-T', 'api-gateway', 'node', '-e', "fetch(process.env.REVISION_URL + '/readyz').then(r => r.text()).then(console.log)"))
