<#
.SYNOPSIS
Prepares a Windows checkout to generate OmniVoice clips. For maintainers only.

.DESCRIPTION
From the repository root:

  powershell -ExecutionPolicy Bypass -File scripts/voice/setup-omnivoice.ps1

Add -Cpu to install the CPU build of PyTorch on a machine with an NVIDIA GPU.
Run the script again at any time; it reuses what is already installed.

Then activate the environment and run the smoke command, which writes a WAV file:

  Set-ExecutionPolicy -Scope Process Bypass
  .\.venv\Scripts\Activate.ps1
  omnivoice-infer --model k2-fsa/OmniVoice --language en --text "Box this lap, box this lap." --output scripts/voice/output/smoke.wav

The first run downloads the model to the Hugging Face cache in your user profile.
To keep it in the checkout instead, first run:

  $env:HF_HOME = "$PWD\scripts\voice\models"

Git ignores scripts/voice/output and scripts/voice/models.

.PARAMETER Cpu
Installs the CPU build of PyTorch and does not look for a GPU.
#>
[CmdletBinding()]
param([switch]$Cpu)

if ([Environment]::OSVersion.Platform -ne 'Win32NT') {
  [Console]::Error.WriteLine('Windows only')
  exit 1
}

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$venvPath = Join-Path $repoRoot '.venv'
$venvPython = Join-Path $venvPath 'Scripts\python.exe'
$outputPath = Join-Path $PSScriptRoot 'output'

$omniVoiceVersion = '0.2.1'
$torchVersion = '2.8.0'
$minimumPython = [version]'3.10'
$maximumPython = [version]'3.13'
$pythonRange = "64-bit (x64) Python $minimumPython to $maximumPython"
$minimumNode = [version]'22.0.0'
$wingetAlreadyInstalled = -1978335135

function Stop-Setup([string]$Step, [string]$Message) {
  [Console]::Error.WriteLine("Setup failed at step '$Step': $Message")
  exit 1
}

function Find-Tool([string]$Name) {
  Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1 -ExpandProperty Source
}

function Read-Tool([string]$Path, [string[]]$Arguments) {
  # Windows PowerShell turns redirected stderr into a terminating error under 'Stop'.
  $ErrorActionPreference = 'Continue'
  try { $output = & $Path @Arguments 2>$null } catch { return $null }
  if ($LASTEXITCODE -ne 0) { return $null }
  return ($output -join "`n").Trim()
}

function Invoke-Tool([string]$Step, [string]$Path, [string[]]$Arguments, [string]$Help, [int[]]$SuccessCodes = @(0)) {
  $ErrorActionPreference = 'Continue'
  try { & $Path @Arguments | Out-Host } catch { Stop-Setup $Step "$Path could not start: $($_.Exception.Message) $Help" }
  if ($LASTEXITCODE -notin $SuccessCodes) { Stop-Setup $Step "exit code $LASTEXITCODE. $Help" }
}

function Update-SessionPath {
  $env:Path = @(
    $env:Path
    [Environment]::GetEnvironmentVariable('Path', 'Machine')
    [Environment]::GetEnvironmentVariable('Path', 'User')
  ) -join ';'
}

function Install-WithWinget([string]$Step, [string]$Id) {
  $winget = Find-Tool 'winget'
  if (-not $winget) {
    Stop-Setup $Step "winget missing. Install App Installer from the Microsoft Store, or install $Id yourself, then run this script again."
  }
  Write-Host "${Step}: not found, installing $Id with winget"
  Invoke-Tool $Step $winget @(
    'install', '--id', $Id, '--exact', '--source', 'winget', '--no-upgrade',
    '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'
  ) "winget could not install $Id." @(0, $wingetAlreadyInstalled)
  Update-SessionPath
}

function Read-Version([string]$Name) {
  $path = Find-Tool $Name
  if ($path -and (Read-Tool $path @('--version')) -match '\d+\.\d+\.\d+') { return [version]$Matches[0] }
  return $null
}

function Confirm-Bun {
  $packageJson = Get-Content (Join-Path $repoRoot 'package.json') -Raw | ConvertFrom-Json
  $minimumBun = [version]($packageJson.packageManager -replace '^bun@', '')
  if (-not (Find-Tool 'bun')) { Install-WithWinget 'Bun' 'Oven-sh.Bun' }
  $version = Read-Version 'bun'
  if (-not $version) { Stop-Setup 'Bun' 'bun --version does not work. Open a new terminal and run this script again.' }
  if ($version -lt $minimumBun) {
    Stop-Setup 'Bun' "Bun $version is too old. Supported: $minimumBun or newer, no maximum. Update Bun, then run this script again."
  }
  Write-Host "Bun: using $version at $(Find-Tool 'bun') (supported: $minimumBun or newer, no maximum)"
}

function Confirm-Node {
  $supported = "$($minimumNode.Major) or newer, no maximum"
  $version = Read-Version 'node'
  $nvm = Find-Tool 'nvm'
  if (-not $version -or $version -lt $minimumNode) {
    $found = if ($version) { "Node.js $version is too old" } else { 'Node.js is missing' }
    if (-not $nvm) {
      Stop-Setup 'Node.js' "$found and nvm is missing. Supported: $supported. Install nvm-windows from https://github.com/coreybutler/nvm-windows/releases, then run this script again."
    }
    Write-Host "Node.js: $found, selecting $($minimumNode.Major) with nvm"
    Invoke-Tool 'Node.js' $nvm @('install', "$($minimumNode.Major)") 'nvm could not install Node.js.'
    Invoke-Tool 'Node.js' $nvm @('use', "$($minimumNode.Major)") 'nvm could not select Node.js. Try again in an administrator terminal.'
    Update-SessionPath
    $version = Read-Version 'node'
    if (-not $version -or $version -lt $minimumNode) {
      Stop-Setup 'Node.js' "nvm did not select a supported version. Run 'nvm use $($minimumNode.Major)' in an administrator terminal, then run this script again."
    }
  }
  $path = Find-Tool 'node'
  $manager = if ($nvm -and $env:NVM_SYMLINK -and $path.StartsWith($env:NVM_SYMLINK, 'OrdinalIgnoreCase')) { 'nvm' } else { 'PATH' }
  Write-Host "Node.js: using $version from $manager at $path (supported: $supported)"
}

function Read-Python([string]$Path) {
  $probe = "import sys, sysconfig; print('%d.%d %s' % (sys.version_info[0], sys.version_info[1], sysconfig.get_platform()))"
  $answer = Read-Tool $Path @('-c', $probe)
  if ($answer -notmatch '^(\d+\.\d+) (\S+)$') { return $null }
  $version = [version]$Matches[1]
  [pscustomobject]@{
    Path = $Path
    Version = $version
    Label = "$version ($($Matches[2]))"
    Supported = $Matches[2] -eq 'win-amd64' -and $version -ge $minimumPython -and $version -le $maximumPython
  }
}

function Find-Pythons {
  $paths = @(Get-Command 'python' -CommandType Application -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
  $launcher = Find-Tool 'py'
  if ($launcher) {
    $paths += @([regex]::Matches([string](Read-Tool $launcher @('-0p')), '(?m)[A-Za-z]:\\.*?\.exe') | ForEach-Object { $_.Value })
  }
  $paths += @(Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python3*\python.exe') -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
  $paths | Select-Object -Unique | ForEach-Object { Read-Python $_ } | Where-Object { $_ }
}

function Select-Python {
  $pythons = @(Find-Pythons)
  if ($pythons.Count -eq 0) {
    Install-WithWinget 'Python' 'Python.Python.3.11'
    $pythons = @(Find-Pythons)
    if ($pythons.Count -eq 0) { Stop-Setup 'Python' 'Python was installed but cannot be found. Open a new terminal and run this script again.' }
  }
  $supported = @($pythons | Where-Object { $_.Supported })
  $python = @($supported | Where-Object { $_.Version -eq [version]'3.11' }) + $supported | Select-Object -First 1
  if (-not $python) {
    $found = ($pythons | ForEach-Object { $_.Label }) -join ', '
    Stop-Setup 'Python' "Python unsupported: found $found. Supported: $pythonRange. Install Python 3.11, then run this script again."
  }
  return $python
}

function Confirm-FFmpeg {
  if (-not (Find-Tool 'ffmpeg')) {
    Install-WithWinget 'FFmpeg' 'Gyan.FFmpeg'
    if (-not (Find-Tool 'ffmpeg')) { Stop-Setup 'FFmpeg' 'FFmpeg was installed but cannot be found. Open a new terminal and run this script again.' }
  }
  Write-Host "FFmpeg: using $(Find-Tool 'ffmpeg') (any version)"
}

function Confirm-Venv {
  if (-not (Test-Path $venvPath)) {
    $python = Select-Python
    Write-Host "Python: using $($python.Label) at $($python.Path) (supported: $pythonRange)"
    Invoke-Tool 'Virtual environment' $python.Path @('-m', 'venv', $venvPath) "Delete $venvPath, then run this script again."
  }
  $python = if (Test-Path $venvPython) { Read-Python $venvPython } else { $null }
  if (-not $python) {
    Stop-Setup 'Virtual environment' "$venvPath is incomplete or its Python was removed. Delete it, then run this script again."
  }
  if (-not $python.Supported) {
    Stop-Setup 'Virtual environment' "Python unsupported: $venvPath uses $($python.Label). Supported: $pythonRange. Delete it, then run this script again."
  }
  Write-Host "Virtual environment: using $venvPath with Python $($python.Label)"
}

function Select-TorchBuild {
  if ($Cpu) {
    Write-Host 'PyTorch: using the CPU build because of -Cpu'
    return 'cpu'
  }
  $nvidiaSmi = Find-Tool 'nvidia-smi'
  if (-not $nvidiaSmi) {
    Write-Host 'PyTorch: no NVIDIA driver found, using the CPU build'
    return 'cpu'
  }
  if ((Read-Tool $nvidiaSmi @()) -notmatch 'CUDA(?: UMD)? Version\s*:\s*(\d+\.\d+)') {
    Stop-Setup 'GPU detection' 'nvidia-smi does not report a CUDA version. Repair the NVIDIA driver, or run this script with -Cpu.'
  }
  $cuda = [version]$Matches[1]
  $build = if ($cuda -ge [version]'12.8') { 'cu128' } elseif ($cuda -ge [version]'12.6') { 'cu126' } else { $null }
  if (-not $build) {
    Stop-Setup 'GPU detection' "GPU wheel unavailable for CUDA $cuda. Supported: CUDA 12.6 or newer. Update the NVIDIA driver, or run this script with -Cpu."
  }
  Write-Host "PyTorch: using the $build build for a driver with CUDA $cuda"
  return $build
}

Confirm-Bun
Confirm-Node
Confirm-FFmpeg
Confirm-Venv

$build = Select-TorchBuild
$isGpu = $build -ne 'cpu'
$torchPackages = @(
  "torch==$torchVersion+$build", "torchaudio==$torchVersion+$build",
  '--extra-index-url', "https://download.pytorch.org/whl/$build"
)
$pipInstall = @('-m', 'pip', 'install', '--disable-pip-version-check')

$torchStep = if ($isGpu) { 'PyTorch GPU wheel' } else { 'PyTorch CPU wheel' }
$torchHelp = "pip failed to install PyTorch $torchVersion+$build. Check the pip output above."
if ($isGpu) { $torchHelp += ' If the GPU wheel is unavailable, run this script with -Cpu.' }
Invoke-Tool $torchStep $venvPython ($pipInstall + $torchPackages) $torchHelp

Invoke-Tool 'OmniVoice packages' $venvPython ($pipInstall + @("omnivoice==$omniVoiceVersion", 'soundfile') + $torchPackages) `
  'pip failed to install OmniVoice. Check the pip output above.'

$device = if ($isGpu) { 'cuda' } else { 'cpu' }
$check = "import torch, torchaudio, soundfile, omnivoice; assert torch.__version__ == '$torchVersion+$build', torch.__version__; torch.ones(1, device='$device').add(1)"
$checkHelp = 'The installed packages do not work. Check the Python output above.'
if ($isGpu) { $checkHelp += ' If this GPU is not supported, run this script with -Cpu.' }
Invoke-Tool 'Installation check' $venvPython @('-c', $check) $checkHelp

New-Item -ItemType Directory -Force $outputPath | Out-Null

Write-Host @"

OmniVoice $omniVoiceVersion is ready. From ${repoRoot}, run:

  Set-ExecutionPolicy -Scope Process Bypass
  .\.venv\Scripts\Activate.ps1
  omnivoice-infer --model k2-fsa/OmniVoice --language en --text "Box this lap, box this lap." --output scripts/voice/output/smoke.wav
"@
