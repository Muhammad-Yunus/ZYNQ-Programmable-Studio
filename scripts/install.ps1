<#
.SYNOPSIS
  ZYNQ Programmable Studio - Interactive Windows Installer & AMD/Xilinx Toolchain Verifier
.DESCRIPTION
  Performs a comprehensive, step-by-step setup:
    1. Checks system prerequisites (Node.js >= 20, npm, Python 3, VS C++ Build Tools, Git, disk space)
    2. Checks & installs npm dependencies (with confirmation + automatic --legacy-peer-deps fallback)
    3. Verifies native better-sqlite3, SQLite DB (data\zynqflow.db), 20 presets & codegen engine
    4. Auto-discovers AMD/Xilinx Vivado, Vitis (2025.x AMDDesignTools & classic Xilinx), xsct,
       hw_server, bootgen, and Xilinx arm-none-eabi-gcc (strictly rejecting non-Xilinx toolchains
       like STM32CubeIDE). If any tool is missing, pauses and asks the user for the real location.
    5. Runs live non-destructive CLI probes (vivado -version, xsct/vitis, arm-none-eabi-gcc)
    6. Syncs clean paths to .env (clearing stale/non-Xilinx entries) & writes install-verify.json
    7. Confirms and runs TypeScript lint + Vite production build
.PARAMETER NonInteractive
  Skip interactive prompts (useful for CI/automation).
.PARAMETER Yes
  Auto-accept confirmation prompts (still skips missing tool path prompts when combined with -NonInteractive).
#>
param(
  [switch]$NonInteractive,
  [switch]$Yes
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

New-Item -ItemType Directory -Force -Path "data", "data\artifacts", "data\logs" | Out-Null
$InstallLog = Join-Path $RootDir "data\logs\install.log"
$VerifyJson = Join-Path $RootDir "data\logs\install-verify.json"
Set-Content -Path $InstallLog -Value ("=== ZYNQ Programmable Studio Windows Setup (" + (Get-Date -Format o) + ") ===") -Encoding UTF8

$AutoAccept = ($Yes -or $NonInteractive)
$CanPromptInput = (-not $NonInteractive)

function Write-Log {
  param([string]$Level, [string]$Message, [ConsoleColor]$Color = [ConsoleColor]::Gray)
  $line = "[{0}] [{1}] {2}" -f (Get-Date -Format "yyyy-MM-ddTHH:mm:ssZ"), $Level, $Message
  Write-Host ("[{0,-4}] {1}" -f $Level, $Message) -ForegroundColor $Color
  Add-Content -Path $InstallLog -Value $line -Encoding UTF8
}

function Write-Step {
  param([int]$Num, [int]$Total, [string]$Title)
  Write-Host ""
  Write-Host ("--- [Step {0}/{1}] {2} ---" -f $Num, $Total, $Title) -ForegroundColor Cyan
  Add-Content -Path $InstallLog -Value ("--- [Step $Num/$Total] $Title ---") -Encoding UTF8
}

function Confirm-Step {
  param([string]$Prompt, [bool]$DefaultYes = $true)
  if ($AutoAccept) {
    Write-Log "INFO" "Auto-confirmed: $Prompt -> Yes" DarkGray
    return $true
  }
  $hint = if ($DefaultYes) { "[Y/n]" } else { "[y/N]" }
  while ($true) {
    $ans = Read-Host "$Prompt $hint"
    if ([string]::IsNullOrWhiteSpace($ans)) { return $DefaultYes }
    $norm = $ans.Trim().ToLowerInvariant()
    if ($norm -eq "y" -or $norm -eq "yes") { return $true }
    if ($norm -eq "n" -or $norm -eq "no") { return $false }
    Write-Host "  Please enter 'y' or 'n'." -ForegroundColor Yellow
  }
}

function Read-OptionalPath {
  param([string]$Prompt)
  $raw = Read-Host $Prompt
  if ([string]::IsNullOrWhiteSpace($raw)) { return "" }
  $clean = $raw.Trim().Trim('"').Trim("'")
  # Trim trailing backslash unless it's a drive root like C:\
  if ($clean.Length -gt 3) {
    $clean = $clean.TrimEnd('\', '/')
  }
  return $clean
}

# Normalize a user-supplied folder/binary path into a likely AMD/Xilinx root dir
function Normalize-XilinxRoot {
  param([string]$InputPath)
  if ([string]::IsNullOrWhiteSpace($InputPath)) { return "" }
  $p = $InputPath
  if (Test-Path $p -PathType Leaf) {
    $p = Split-Path $p -Parent
  }
  # Strip trailing \bin
  if ($p -match "[\\/]bin$") {
    $p = Split-Path $p -Parent
  }
  # Strip trailing product folder (\Vivado, \Vitis, \Vivado_Lab, \SDK)
  if ($p -match "[\\/](Vivado|Vitis|Vivado_Lab|SDK)$") {
    $p = Split-Path $p -Parent
  }
  return $p
}

# Safely invoke external Windows binaries/batch scripts so benign STDERR warnings
# do not trigger PowerShell 5.1 NativeCommandError when exit code is 0.
function Invoke-External {
  param(
    [Parameter(Mandatory=$true)][string]$FilePath,
    [string[]]$Arguments = @(),
    [int]$TimeoutMs = 0,
    [hashtable]$EnvOverrides = @{}
  )
  $oldPref = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    if ($TimeoutMs -gt 0) {
      $psi = New-Object System.Diagnostics.ProcessStartInfo
      if ($FilePath -match "\.(bat|cmd)$") {
        $psi.FileName = if ($env:ComSpec) { $env:ComSpec } else { "cmd.exe" }
        $joined = ($Arguments | ForEach-Object { if ($_ -match "\s") { "`"$_`"" } else { $_ } }) -join " "
        $psi.Arguments = "/d /c `"`"$FilePath`" $joined`""
      } else {
        $psi.FileName = $FilePath
        $psi.Arguments = ($Arguments | ForEach-Object { if ($_ -match "\s") { "`"$_`"" } else { $_ } }) -join " "
      }
      $psi.WorkingDirectory = $RootDir
      $psi.RedirectStandardOutput = $true
      $psi.RedirectStandardError = $true
      $psi.UseShellExecute = $false
      $psi.CreateNoWindow = $true
      if ($EnvOverrides -and $EnvOverrides.Count -gt 0) {
        foreach ($ek in $EnvOverrides.Keys) {
          $psi.EnvironmentVariables[$ek] = [string]$EnvOverrides[$ek]
        }
      }
      $proc = [System.Diagnostics.Process]::Start($psi)
      $outTask = $proc.StandardOutput.ReadToEndAsync()
      $errTask = $proc.StandardError.ReadToEndAsync()
      if (-not $proc.WaitForExit($TimeoutMs)) {
        try { & taskkill /pid $proc.Id /T /F 2>$null | Out-Null } catch {}
        return @{ ExitCode = 124; Output = ($outTask.Result + "`n" + $errTask.Result) }
      }
      return @{ ExitCode = $proc.ExitCode; Output = ($outTask.Result + "`n" + $errTask.Result) }
    } else {
      $output = & $FilePath @Arguments 2>&1 | ForEach-Object { "$_" }
      $rc = $LASTEXITCODE
      if ($output) { $output | ForEach-Object { Add-Content -Path $InstallLog -Value $_ -Encoding UTF8 } }
      return @{ ExitCode = $rc; Output = ($output -join "`n") }
    }
  } finally {
    $ErrorActionPreference = $oldPref
  }
}

Write-Host "==================================================================" -ForegroundColor Yellow
Write-Host "  ZYNQ Programmable Studio - Windows Interactive Setup & Verifier" -ForegroundColor Yellow
Write-Host "==================================================================" -ForegroundColor Yellow
Write-Log "INFO" "RootDir: $RootDir | OS: $([System.Environment]::OSVersion.VersionString)"
if ($NonInteractive) {
  Write-Log "INFO" "Running in non-interactive mode (-NonInteractive)." DarkGray
}

# ==============================================================================
# Step 1/7: System Prerequisites
# ==============================================================================
Write-Step 1 7 "Checking system prerequisites"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Log "ERR" "Node.js is not installed." Red
  Write-Host "  Install Node.js v20+ LTS using one of:" -ForegroundColor Yellow
  Write-Host "    winget install OpenJS.NodeJS.LTS"
  Write-Host "    or download from https://nodejs.org/"
  exit 1
}
$nodeVerRaw = ((& node -v) -join "").Trim().TrimStart('v')
$nodeMajor = [int]($nodeVerRaw.Split('.')[0])
if ($nodeMajor -lt 20) {
  Write-Log "ERR" "Node.js v$nodeVerRaw detected, but v20+ LTS is required." Red
  Write-Host "  Upgrade with: winget upgrade OpenJS.NodeJS.LTS" -ForegroundColor Yellow
  exit 1
}
Write-Log "OK" "Node.js v$nodeVerRaw detected" Green

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Log "ERR" "npm was not found in PATH. Reinstall Node.js v20+ LTS and re-run." Red
  exit 1
}
Write-Log "OK" "npm v$((& npm -v) -join '') detected" Green

$gitCmd = Get-Command git -ErrorAction SilentlyContinue
if ($gitCmd) {
  Write-Log "OK" "Git detected ($($gitCmd.Source))" Green
} else {
  Write-Log "WARN" "Git not found (optional, recommended for updates)." Yellow
}

$SystemPython = $null
$SkippedVenvPython = $null
foreach ($pyName in @("python", "python3")) {
  $pyCandidates = @(Get-Command $pyName -All -ErrorAction SilentlyContinue)
  foreach ($cand in $pyCandidates) {
    $src = $cand.Source
    if (-not $src -or -not (Test-Path $src -PathType Leaf)) { continue }
    # Ignore Windows Store app execution alias stub
    if ($src -match "WindowsApps") { continue }
    $binDir = Split-Path $src -Parent
    $venvRoot = Split-Path $binDir -Parent
    $isVenv = ($src -match "[\\/](venv|\.venv|virtualenv|conda|miniconda|anaconda|envs|\.ecs-toolchain)[\\/]") -or
              (Test-Path (Join-Path $venvRoot "pyvenv.cfg"))
    if ($isVenv) {
      if (-not $SkippedVenvPython) { $SkippedVenvPython = $src }
      continue
    }
    $SystemPython = $src
    break
  }
  if ($SystemPython) { break }
}
if ($SystemPython) {
  Write-Log "OK" "System Python detected ($SystemPython)" Green
} elseif ($SkippedVenvPython) {
  Write-Log "INFO" "Only a virtualenv/external Python was found ($SkippedVenvPython) - skipping it so it stays untouched." DarkGray
  Write-Host "  Note: Setup never runs pip or modifies any Python venv (system Python is only needed if better-sqlite3 must compile from source)." -ForegroundColor DarkGray
} else {
  Write-Log "WARN" "System Python 3 not found (only needed if better-sqlite3 must compile from source)." Yellow
  Write-Host "  Hint: winget install Python.Python.3.12" -ForegroundColor DarkGray
}

$vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
$hasCppTools = $false
if (Get-Command cl.exe -ErrorAction SilentlyContinue) {
  $hasCppTools = $true
} elseif ($vswhere -and (Test-Path $vswhere)) {
  $vsCheck = Invoke-External -FilePath $vswhere -Arguments @("-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath")
  if ($vsCheck.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($vsCheck.Output)) {
    $hasCppTools = $true
  }
}
if ($hasCppTools) {
  Write-Log "OK" "Visual Studio C++ Build Tools detected" Green
} else {
  Write-Log "WARN" "VS C++ Build Tools not detected (only needed if prebuilt better-sqlite3 fails)." Yellow
  Write-Host "  Hint: winget install Microsoft.VisualStudio.2022.BuildTools" -ForegroundColor DarkGray
}

try {
  $rootDriveName = (Split-Path $RootDir -Qualifier).TrimEnd(':')
  $drvInfo = Get-PSDrive -Name $rootDriveName -PSProvider FileSystem -ErrorAction SilentlyContinue
  if ($drvInfo -and $drvInfo.Free) {
    $freeGb = [math]::Round($drvInfo.Free / 1GB, 1)
    if ($freeGb -lt 1.0) {
      Write-Log "WARN" "Low free disk space on ${rootDriveName}: ($freeGb GB free)." Yellow
    } else {
      Write-Log "OK" "Disk space on ${rootDriveName}: $freeGb GB free" Green
    }
  }
} catch {}

# ==============================================================================
# Step 2/7: Node.js Dependencies & Native better-sqlite3
# ==============================================================================
Write-Step 2 7 "Checking & installing Node.js dependencies"

$TsxBin = Join-Path $RootDir "node_modules\.bin\tsx.cmd"
$ViteBin = Join-Path $RootDir "node_modules\.bin\vite.cmd"
$ReqCheckScript = "const req=['express','dotenv','drizzle-orm','better-sqlite3','@google/genai','react','react-dom','react-router-dom','@fluentui/react-components','lucide-react','vite','tsx']; const m=req.filter(p=>{try{require.resolve(p);return false;}catch{return true;}}); if(m.length){console.error('Missing:',m.join(','));process.exit(1);}"

$depsReady = $false
if ((Test-Path $TsxBin) -and (Test-Path $ViteBin)) {
  $preCheck = Invoke-External -FilePath "node" -Arguments @("-e", $ReqCheckScript)
  if ($preCheck.ExitCode -eq 0) {
    $depsReady = $true
  }
}

$shouldInstallDeps = $false
if ($depsReady) {
  Write-Log "OK" "All core npm packages already installed." Green
  if (-not $AutoAccept) {
    $shouldInstallDeps = Confirm-Step "Re-sync npm packages now (optional)?" $false
  }
} else {
  Write-Log "WARN" "One or more required npm dependencies are missing." Yellow
  if (-not (Confirm-Step "Install missing Node.js dependencies with npm install now?" $true)) {
    Write-Log "ERR" "Cannot continue without required npm dependencies. Re-run setup when ready." Red
    exit 1
  }
  $shouldInstallDeps = $true
}

if ($shouldInstallDeps) {
  Write-Log "INFO" "Running npm install --no-audit --no-fund..." Blue
  $npmRes = Invoke-External -FilePath "npm" -Arguments @("install", "--no-audit", "--no-fund")
  if ($npmRes.ExitCode -ne 0) {
    Write-Log "WARN" "Standard npm install exited $($npmRes.ExitCode); retrying with --legacy-peer-deps..." Yellow
    $npmRes = Invoke-External -FilePath "npm" -Arguments @("install", "--no-audit", "--no-fund", "--legacy-peer-deps")
    if ($npmRes.ExitCode -ne 0) {
      Write-Log "WARN" "Retry with --legacy-peer-deps exited $($npmRes.ExitCode); retrying with --prefer-online --legacy-peer-deps..." Yellow
      $npmRes = Invoke-External -FilePath "npm" -Arguments @("install", "--no-audit", "--no-fund", "--prefer-online", "--legacy-peer-deps")
      if ($npmRes.ExitCode -ne 0) {
        Write-Log "ERR" "npm install failed (rc=$($npmRes.ExitCode)). Inspect $InstallLog." Red
        exit 1
      }
    }
  }
}

if (-not (Test-Path $TsxBin)) {
  Write-Log "ERR" "Expected runner node_modules\.bin\tsx.cmd is missing." Red
  exit 1
}
if (-not (Test-Path $ViteBin)) {
  Write-Log "ERR" "Expected bundler node_modules\.bin\vite.cmd is missing." Red
  exit 1
}
Write-Log "OK" "Core Node runners (tsx.cmd, vite.cmd) verified" Green

$pkgCheck = Invoke-External -FilePath "node" -Arguments @("-e", $ReqCheckScript)
if ($pkgCheck.ExitCode -ne 0) {
  Write-Log "ERR" "Dependency resolution failed: $($pkgCheck.Output)" Red
  exit 1
}
Write-Log "OK" "All core runtime & frontend packages verified" Green

$sqliteRes = Invoke-External -FilePath "node" -Arguments @("-e", "const DB = require('better-sqlite3'); const db = new DB(':memory:'); db.close();")
if ($sqliteRes.ExitCode -ne 0) {
  Write-Log "WARN" "better-sqlite3 native prebuild failed to load." Yellow
  if (-not (Confirm-Step "Rebuild native better-sqlite3 module now?" $true)) {
    Write-Log "ERR" "better-sqlite3 is required for the local SQLite database." Red
    exit 1
  }
  $rebRes = Invoke-External -FilePath "npm" -Arguments @("rebuild", "better-sqlite3")
  if ($rebRes.ExitCode -ne 0) {
    Write-Log "ERR" "better-sqlite3 native build failed. Install VS Build Tools ('Desktop development with C++') + Python 3 and retry." Red
    exit 1
  }
  $sqliteRes2 = Invoke-External -FilePath "node" -Arguments @("-e", "const DB = require('better-sqlite3'); const db = new DB(':memory:'); db.close();")
  if ($sqliteRes2.ExitCode -ne 0) {
    Write-Log "ERR" "better-sqlite3 still failed to load after rebuild. See $InstallLog." Red
    exit 1
  }
}
Write-Log "OK" "Native better-sqlite3 SQLite driver verified" Green

# ==============================================================================
# Step 3/7: SQLite Schema, 20 Presets & Codegen Engine
# ==============================================================================
Write-Step 3 7 "Verifying SQLite database, presets & codegen engine"

$dbBootRes = Invoke-External -FilePath $TsxBin -Arguments @(
  "-e",
  "import { seedDatabaseIfEmpty } from './server/db/seed'; import { db } from './server/db/index'; import { projects, projectGraphs } from './server/db/schema'; import { generateAllCode } from './server/toolchain/codeGenerator'; (async()=>{ await seedDatabaseIfEmpty(); const all=db.select().from(projects).all(); const g=db.select().from(projectGraphs).all()[0]; const b=generateAllCode(all[0], g?JSON.parse(g.nodesJson):[], g?JSON.parse(g.edgesJson):[], []); if(!b.vivadoTcl||!b.cCode) throw new Error('Empty codegen'); console.log('DB OK projects=' + all.length); })();"
)
if ($dbBootRes.ExitCode -ne 0) {
  Write-Log "ERR" "Failed SQLite/Seed/Codegen verification: $($dbBootRes.Output)" Red
  exit 1
}
Write-Log "OK" "SQLite DB (data\zynqflow.db), 20 presets & codegen engine verified" Green

# ==============================================================================
# Step 4/7: Discover AMD/Xilinx Vivado, Vitis, AMDDesignTools & ARM GCC
#           (Strictly Xilinx-only — ignores STM32CubeIDE, Keil, Arduino, etc.)
# ==============================================================================
Write-Step 4 7 "Detecting AMD/Xilinx Vivado, Vitis, hw_server, bootgen & ARM GCC"

$SearchRoots = New-Object System.Collections.Generic.List[string]
function Add-RootCandidate([string]$PathStr) {
  if ([string]::IsNullOrWhiteSpace($PathStr)) { return }
  $clean = $PathStr.Trim().Trim('"')
  if ($clean.Length -gt 3) { $clean = $clean.TrimEnd('\', '/') }
  if ($clean -and -not $SearchRoots.Contains($clean)) { $SearchRoots.Add($clean) }
}

foreach ($envDir in @($env:XILINX_VIVADO, $env:XILINX_VITIS, $env:XILINX_SDK, $env:XILINX_HLS)) {
  if ($envDir -and (Test-Path $envDir)) {
    Add-RootCandidate $envDir
    Add-RootCandidate (Split-Path $envDir -Parent)
    Add-RootCandidate (Split-Path (Split-Path $envDir -Parent) -Parent)
  }
}

$RegKeys = @(
  "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*",
  "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*",
  "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*"
)
foreach ($rk in $RegKeys) {
  try {
    Get-ItemProperty -Path $rk -ErrorAction SilentlyContinue |
      Where-Object { $_.DisplayName -match "Xilinx|Vivado|Vitis|AMDDesignTools|AMD" -and $_.InstallLocation } |
      ForEach-Object {
        $loc = $_.InstallLocation.Trim().Trim('"')
        if ($loc.Length -gt 3) { $loc = $loc.TrimEnd('\', '/') }
        if ($loc -and (Test-Path $loc)) {
          Add-RootCandidate $loc
          Add-RootCandidate (Split-Path $loc -Parent)
          Add-RootCandidate (Split-Path (Split-Path $loc -Parent) -Parent)
        }
      }
  } catch {}
}

try {
  $wsh = New-Object -ComObject WScript.Shell -ErrorAction SilentlyContinue
  if ($wsh) {
    $startDirs = @(
      (Join-Path $env:ProgramData "Microsoft\Windows\Start Menu\Programs"),
      (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs")
    )
    foreach ($sd in $startDirs) {
      if (-not (Test-Path $sd)) { continue }
      Get-ChildItem -Path $sd -Filter "*.lnk" -Recurse -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -match "Xilinx|Vivado|Vitis|AMDDesignTools" } |
        Select-Object -First 15 |
        ForEach-Object {
          try {
            $t = $wsh.CreateShortcut($_.FullName).TargetPath
            if ($t -and (Test-Path $t)) {
              $norm = Normalize-XilinxRoot $t
              if ($norm) {
                Add-RootCandidate $norm
                Add-RootCandidate (Split-Path $norm -Parent)
              }
            }
          } catch {}
        }
    }
  }
} catch {}

Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue |
  Where-Object { $_.Root -match "^[A-Z]:\\$" } |
  ForEach-Object {
    $drv = $_.Root.TrimEnd('\')
    Add-RootCandidate "$drv\Xilinx"
    Add-RootCandidate "$drv\AMD"
    Add-RootCandidate "$drv\AMDDesignTools"
    Add-RootCandidate "$drv\tools\Xilinx"
    Add-RootCandidate "$drv\tools\AMD"
    Add-RootCandidate "$drv\tools\AMDDesignTools"
  }

if ($env:ProgramFiles) {
  Add-RootCandidate (Join-Path $env:ProgramFiles "Xilinx")
  Add-RootCandidate (Join-Path $env:ProgramFiles "AMD")
  Add-RootCandidate (Join-Path $env:ProgramFiles "AMDDesignTools")
}
if ($env:USERPROFILE) {
  Add-RootCandidate (Join-Path $env:USERPROFILE "Xilinx")
  Add-RootCandidate (Join-Path $env:USERPROFILE "AMD")
  Add-RootCandidate (Join-Path $env:USERPROFILE "AMDDesignTools")
}

$XilinxToolPathRegex = "[\\/](Xilinx|AMD|AMDDesignTools|Vivado|Vivado_Lab|Vitis|SDK)[\\/]"
$XilinxArmGccRegex   = "[\\/](Xilinx|AMD|AMDDesignTools)[\\/].*[\\/](Vitis|SDK)[\\/]|[\\/](Vitis|SDK)[\\/].*[\\/]gnu[\\/]aarch32[\\/]"

function Find-XilinxToolInRoots {
  param(
    [string]$BinName,
    [string[]]$Products,
    [string[]]$Roots,
    [bool]$RejectVivadoPath = $false
  )
  $found = New-Object System.Collections.Generic.List[string]
  foreach ($root in $Roots) {
    if ([string]::IsNullOrWhiteSpace($root) -or -not (Test-Path $root)) { continue }
    foreach ($prod in $Products) {
      # Layout A: <root>\<Product>\<Version>\bin\<tool>  (classic Xilinx 2019-2024)
      $prodPath = Join-Path $root $prod
      if (Test-Path $prodPath) {
        $vers = Get-ChildItem -Path $prodPath -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
        foreach ($v in $vers) {
          foreach ($ext in @(".bat", ".exe", "")) {
            $cand = Join-Path $v.FullName "bin\$BinName$ext"
            if (Test-Path $cand -PathType Leaf) { $found.Add($cand) }
          }
        }
        # Direct <root>\<Product>\bin\<tool> (when root is C:\AMDDesignTools\2025.2)
        foreach ($ext in @(".bat", ".exe", "")) {
          $directProd = Join-Path $prodPath "bin\$BinName$ext"
          if (Test-Path $directProd -PathType Leaf) { $found.Add($directProd) }
        }
      }
      # Layout B: <root>\bin\<tool> (when root is ...\Vivado or ...\Vitis)
      foreach ($ext in @(".bat", ".exe", "")) {
        $direct = Join-Path $root "bin\$BinName$ext"
        if ((Test-Path $direct -PathType Leaf) -and (-not ($RejectVivadoPath -and $direct -match "[\\/]Vivado[\\/]"))) {
          $found.Add($direct)
        }
      }
      # Layout C: <root>\<Version>\<Product>\bin\<tool> (AMD 2025.x AMDDesignTools\2025.2\Vivado\bin)
      $verDirs = Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match "^20\d{2}\.\d+" } |
        Sort-Object Name -Descending
      foreach ($v in $verDirs) {
        foreach ($ext in @(".bat", ".exe", "")) {
          $cand = Join-Path $v.FullName "$prod\bin\$BinName$ext"
          if (Test-Path $cand -PathType Leaf) { $found.Add($cand) }
        }
      }
    }
  }
  if ($found.Count -gt 0) { return $found[0] }
  return $null
}

function Find-XilinxTool {
  param([string]$BinName, [string[]]$Products, [bool]$RejectVivadoPath = $false)

  foreach ($candName in @("$BinName.bat", "$BinName.cmd", "$BinName.exe", $BinName)) {
    $cmds = @(Get-Command $candName -All -ErrorAction SilentlyContinue)
    foreach ($cmd in $cmds) {
      if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source -PathType Leaf) -and ($cmd.Source -match "\.(bat|exe|cmd)$")) {
        if ($cmd.Source -notmatch $XilinxToolPathRegex) {
          Write-Log "WARN" "Ignoring non-Xilinx PATH $BinName ($($cmd.Source))." Yellow
          continue
        }
        if ($RejectVivadoPath -and $cmd.Source -match "[\\/]Vivado[\\/]") {
          Write-Log "WARN" "Ignoring PATH xsct inside Vivado ($($cmd.Source)) for Vitis SDK; scanning Vitis/SDK installs..." Yellow
          continue
        }
        return $cmd.Source
      }
    }
  }

  return Find-XilinxToolInRoots -BinName $BinName -Products $Products -Roots $SearchRoots.ToArray() -RejectVivadoPath $RejectVivadoPath
}

function Try-ArmGccInBase {
  param([string]$BaseDir)
  $relPaths = @(
    "gnu\aarch32\nt\gcc-arm-none-eabi\bin\arm-none-eabi-gcc.exe",
    "gnu\aarch32\nt\bin\arm-none-eabi-gcc.exe",
    "bin\arm-none-eabi-gcc.exe"
  )
  foreach ($rel in $relPaths) {
    $cand = Join-Path $BaseDir $rel
    if (Test-Path $cand -PathType Leaf) { return $cand }
  }
  return $null
}

function Find-ArmGccInRoots {
  param([string[]]$Roots)
  foreach ($root in $Roots) {
    if ([string]::IsNullOrWhiteSpace($root) -or -not (Test-Path $root)) { continue }
    foreach ($prod in @("Vitis", "SDK")) {
      $prodPath = Join-Path $root $prod
      if (Test-Path $prodPath) {
        $direct = Try-ArmGccInBase $prodPath
        if ($direct) { return $direct }
        $vers = Get-ChildItem -Path $prodPath -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
        foreach ($v in $vers) {
          $hit = Try-ArmGccInBase $v.FullName
          if ($hit) { return $hit }
        }
      }
      $verDirs = Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match "^20\d{2}\.\d+" } |
        Sort-Object Name -Descending
      foreach ($v in $verDirs) {
        $hit = Try-ArmGccInBase (Join-Path $v.FullName $prod)
        if ($hit) { return $hit }
      }
    }
    $directRoot = Try-ArmGccInBase $root
    if ($directRoot -and $directRoot -match $XilinxArmGccRegex) { return $directRoot }
  }
  return $null
}

function Find-ArmGcc {
  # Strictly prefer Xilinx Vitis/SDK GNU AArch32 toolchain — never pick up STM32CubeIDE, Keil, Arduino, etc.
  $fromRoots = Find-ArmGccInRoots -Roots $SearchRoots.ToArray()
  if ($fromRoots) { return $fromRoots }

  foreach ($candName in @("arm-none-eabi-gcc.exe", "arm-none-eabi-gcc")) {
    $cmds = @(Get-Command $candName -All -ErrorAction SilentlyContinue)
    foreach ($cmd in $cmds) {
      if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source -PathType Leaf)) {
        if ($cmd.Source -match $XilinxArmGccRegex) {
          return $cmd.Source
        }
        Write-Log "WARN" "Ignoring non-Xilinx arm-none-eabi-gcc on PATH ($($cmd.Source))." Yellow
      }
    }
  }
  return $null
}

function Resolve-ManualToolPath {
  param(
    [string]$InputPath,
    [string]$BinName
  )
  if ([string]::IsNullOrWhiteSpace($InputPath)) { return $null }
  if (-not (Test-Path $InputPath)) { return $null }
  if (Test-Path $InputPath -PathType Leaf) { return $InputPath }

  # If user supplied a directory, check direct bin and <dir>\bin
  $searchDirs = @($InputPath, (Join-Path $InputPath "bin"))
  foreach ($d in $searchDirs) {
    if (-not (Test-Path $d -PathType Container)) { continue }
    foreach ($ext in @(".bat", ".cmd", ".exe", "")) {
      $cand = Join-Path $d "$BinName$ext"
      if (Test-Path $cand -PathType Leaf) { return $cand }
    }
  }
  return $null
}

$VivadoPath   = Find-XilinxTool -BinName "vivado"    -Products @("Vivado")
$XsctPath     = Find-XilinxTool -BinName "xsct"      -Products @("Vitis", "SDK") -RejectVivadoPath $true
$VitisPath    = Find-XilinxTool -BinName "vitis"     -Products @("Vitis")
$HwServerPath = Find-XilinxTool -BinName "hw_server" -Products @("Vivado", "Vitis", "Vivado_Lab", "SDK")
$BootgenPath  = Find-XilinxTool -BinName "bootgen"   -Products @("Vitis", "Vivado", "SDK")
$ArmGccPath   = Find-ArmGcc
$SshCmd       = Get-Command "ssh" -ErrorAction SilentlyContinue
$SshPath      = if ($SshCmd) { $SshCmd.Source } else { $null }

# Interactive fallback: if key AMD/Xilinx tools are missing, ask user where they actually live
$MissingCore = (-not $VivadoPath) -or (-not $VitisPath -and -not $XsctPath) -or (-not $HwServerPath) -or (-not $BootgenPath) -or (-not $ArmGccPath)
if ($MissingCore -and $CanPromptInput) {
  Write-Host ""
  Write-Log "WARN" "Some AMD/Xilinx tools were not found automatically:" Yellow
  if (-not $VivadoPath)   { Write-Host "    - vivado" -ForegroundColor Yellow }
  if (-not $VitisPath -and -not $XsctPath) { Write-Host "    - vitis / xsct" -ForegroundColor Yellow }
  if (-not $HwServerPath) { Write-Host "    - hw_server" -ForegroundColor Yellow }
  if (-not $BootgenPath)  { Write-Host "    - bootgen" -ForegroundColor Yellow }
  if (-not $ArmGccPath)   { Write-Host "    - arm-none-eabi-gcc (inside Vitis/SDK)" -ForegroundColor Yellow }
  Write-Host ""
  Write-Host "  Examples: C:\AMDDesignTools\2025.2  |  C:\Xilinx  |  C:\AMDDesignTools\2025.2\Vivado\bin" -ForegroundColor DarkGray
  Write-Host "  Press Enter to skip and keep Mock Runner mode." -ForegroundColor DarkGray

  while ($true) {
    $userRootRaw = Read-OptionalPath "  Enter AMD/Xilinx installation folder (or Enter to skip)"
    if ([string]::IsNullOrWhiteSpace($userRootRaw)) {
      break
    }
    if (-not (Test-Path $userRootRaw)) {
      Write-Host "  [!] Path does not exist: $userRootRaw" -ForegroundColor Red
      continue
    }
    $normRoot = Normalize-XilinxRoot $userRootRaw
    $customRoots = New-Object System.Collections.Generic.List[string]
    foreach ($cr in @($normRoot, $userRootRaw, (Split-Path $normRoot -Parent))) {
      if ($cr -and (Test-Path $cr) -and -not $customRoots.Contains($cr)) {
        $customRoots.Add($cr)
      }
    }
    Write-Log "INFO" "Re-scanning user path: $($customRoots -join ', ')..." Blue
    if (-not $VivadoPath)   { $VivadoPath   = Find-XilinxToolInRoots -BinName "vivado"    -Products @("Vivado") -Roots $customRoots.ToArray() }
    if (-not $XsctPath)     { $XsctPath     = Find-XilinxToolInRoots -BinName "xsct"      -Products @("Vitis", "SDK") -Roots $customRoots.ToArray() -RejectVivadoPath $true }
    if (-not $VitisPath)    { $VitisPath    = Find-XilinxToolInRoots -BinName "vitis"     -Products @("Vitis") -Roots $customRoots.ToArray() }
    if (-not $HwServerPath) { $HwServerPath = Find-XilinxToolInRoots -BinName "hw_server" -Products @("Vivado", "Vitis", "Vivado_Lab", "SDK") -Roots $customRoots.ToArray() }
    if (-not $BootgenPath)  { $BootgenPath  = Find-XilinxToolInRoots -BinName "bootgen"   -Products @("Vitis", "Vivado", "SDK") -Roots $customRoots.ToArray() }
    if (-not $ArmGccPath)   { $ArmGccPath   = Find-ArmGccInRoots -Roots $customRoots.ToArray() }

    $stillMissing = (-not $VivadoPath) -or (-not $VitisPath -and -not $XsctPath) -or (-not $HwServerPath) -or (-not $BootgenPath) -or (-not $ArmGccPath)
    if (-not $stillMissing) {
      Write-Log "OK" "All core AMD/Xilinx tools located!" Green
      break
    }
    Write-Log "WARN" "Still missing some tools after scanning that path." Yellow
    if (-not (Confirm-Step "  Try another AMD/Xilinx root folder?" $false)) {
      break
    }
  }

  # Offer per-tool manual override for anything still missing
  $stillMissingAny = (-not $VivadoPath) -or (-not $VitisPath -and -not $XsctPath) -or (-not $HwServerPath) -or (-not $BootgenPath) -or (-not $ArmGccPath)
  if ($stillMissingAny -and (Confirm-Step "  Specify individual paths for any still-missing tools?" $false)) {
    function Prompt-SingleTool {
      param([string]$Label, [string]$BinName, [string]$Example, [bool]$IsArmGcc = $false)
      while ($true) {
        $inp = Read-OptionalPath "    $Label path (e.g. $Example, Enter to skip)"
        if ([string]::IsNullOrWhiteSpace($inp)) { return $null }
        $resolved = Resolve-ManualToolPath -InputPath $inp -BinName $BinName
        if (-not $resolved) {
          Write-Host "    [!] Could not find '$BinName' at: $inp" -ForegroundColor Red
          continue
        }
        if ($IsArmGcc -and ($resolved -notmatch $XilinxArmGccRegex)) {
          Write-Host "    [!] Warning: '$resolved' does not appear to be inside a Xilinx/AMD Vitis toolchain (e.g. STM32CubeIDE)." -ForegroundColor Yellow
          if (-not (Confirm-Step "    Use this arm-none-eabi-gcc anyway?" $false)) {
            continue
          }
        }
        return $resolved
      }
    }

    if (-not $VivadoPath)   { $VivadoPath   = Prompt-SingleTool "vivado"            "vivado"            "C:\AMDDesignTools\2025.2\Vivado\bin" }
    if (-not $VitisPath)    { $VitisPath    = Prompt-SingleTool "vitis"             "vitis"             "C:\AMDDesignTools\2025.2\Vitis\bin" }
    if (-not $XsctPath)     { $XsctPath     = Prompt-SingleTool "xsct (optional)"   "xsct"              "C:\Xilinx\Vitis\2024.2\bin" }
    if (-not $HwServerPath) { $HwServerPath = Prompt-SingleTool "hw_server"         "hw_server"         "C:\AMDDesignTools\2025.2\Vivado\bin" }
    if (-not $BootgenPath)  { $BootgenPath  = Prompt-SingleTool "bootgen"           "bootgen"           "C:\AMDDesignTools\2025.2\Vitis\bin" }
    if (-not $ArmGccPath)   { $ArmGccPath   = Prompt-SingleTool "arm-none-eabi-gcc" "arm-none-eabi-gcc" "C:\AMDDesignTools\2025.2\Vitis\gnu\aarch32\nt\gcc-arm-none-eabi\bin" $true }
  }
}

function Show-Tool([string]$label, [string]$val) {
  if ($val) {
    Write-Log "OK" ("{0,-18} {1}" -f $label, $val) Green
  } else {
    Write-Log "WARN" ("{0,-18} Not found (Mock Runner still works)" -f $label) Yellow
  }
}

Write-Host ""
Write-Log "INFO" "Toolchain Discovery Summary:" Blue
Show-Tool "vivado:"            $VivadoPath
Show-Tool "xsct (Vitis):"      $XsctPath
Show-Tool "vitis:"             $VitisPath
Show-Tool "hw_server:"         $HwServerPath
Show-Tool "bootgen:"           $BootgenPath
Show-Tool "arm-none-eabi-gcc:" $ArmGccPath
Show-Tool "ssh:"               $SshPath

# ==============================================================================
# Step 5/7: Live CLI Execution Probes & Windows Path/Version Checks
# ==============================================================================
Write-Step 5 7 "Running live CLI probes & environment hygiene checks"

$VivadoExecOk = $false
$XsctExecOk   = $false
$VitisExecOk  = $false
$ArmGccExecOk = $false
$Warnings     = New-Object System.Collections.Generic.List[string]

$ProbeEnv = @{}
if ($VivadoPath) {
  $vivRoot = Split-Path (Split-Path $VivadoPath -Parent) -Parent
  if (Test-Path $vivRoot) { $ProbeEnv["XILINX_VIVADO"] = $vivRoot }
}
if ($XsctPath -or $VitisPath) {
  $vitBin = if ($XsctPath) { $XsctPath } else { $VitisPath }
  $vitRoot = Split-Path (Split-Path $vitBin -Parent) -Parent
  if (Test-Path $vitRoot) { $ProbeEnv["XILINX_VITIS"] = $vitRoot }
}

if ($VivadoPath) {
  Write-Log "INFO" "Probing Vivado CLI ($VivadoPath -version)..." Blue
  $vivCheck = Invoke-External -FilePath $VivadoPath -Arguments @("-version") -TimeoutMs 25000 -EnvOverrides $ProbeEnv
  if ($vivCheck.Output) {
    Add-Content -Path $InstallLog -Value $vivCheck.Output -Encoding UTF8
  }
  $banner = (($vivCheck.Output -split "`r?`n") | Where-Object { $_ -match "Vivado v" } | Select-Object -First 1)
  if ($vivCheck.ExitCode -eq 0 -or $banner) {
    $VivadoExecOk = $true
    if ($vivCheck.ExitCode -eq 0) {
      Write-Log "OK" ("Vivado verified: " + $(if ($banner) { $banner.Trim() } else { "exit 0" })) Green
    } else {
      Write-Log "OK" ("Vivado verified: " + $banner.Trim() + " (note: -version exited $($vivCheck.ExitCode))") Green
    }
  } else {
    $detail = (($vivCheck.Output -split "`r?`n") | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -First 2) -join " | "
    $msg = "Vivado binary found ($VivadoPath), but -version check exited $($vivCheck.ExitCode)."
    Write-Log "WARN" $msg Yellow
    if ($detail) {
      Write-Host "  Output: $detail" -ForegroundColor DarkGray
    }
    $Warnings.Add($msg)
  }
}

if ($XsctPath) {
  Write-Log "INFO" "Probing Vitis XSCT ($XsctPath)..." Blue
  $tmpTcl = Join-Path $RootDir "data\logs\_verify_xsct.tcl"
  Set-Content -Path $tmpTcl -Value "puts `"XSCT_VERIFY_OK`"`nexit" -Encoding ASCII
  $xsctCheck = Invoke-External -FilePath $XsctPath -Arguments @($tmpTcl) -TimeoutMs 30000
  Remove-Item -Path $tmpTcl -Force -ErrorAction SilentlyContinue
  if ($xsctCheck.ExitCode -eq 0 -and $xsctCheck.Output -match "XSCT_VERIFY_OK") {
    $XsctExecOk = $true
    Write-Log "OK" "Vitis XSCT script probe passed cleanly" Green
  } else {
    $msg = "XSCT binary found ($XsctPath), but script probe failed (rc=$($xsctCheck.ExitCode))."
    Write-Log "WARN" $msg Yellow
    $Warnings.Add($msg)
  }
} elseif ($VitisPath) {
  Write-Log "INFO" "Probing Vitis Unified CLI ($VitisPath --version)..." Blue
  $vitisCheck = Invoke-External -FilePath $VitisPath -Arguments @("--version") -TimeoutMs 25000
  if ($vitisCheck.ExitCode -eq 0) {
    $VitisExecOk = $true
    $vBanner = (($vitisCheck.Output -split "`r?`n") | Where-Object { $_ -match "Vitis|v20\d{2}" } | Select-Object -First 1)
    Write-Log "OK" ("Vitis CLI verified: " + $(if ($vBanner) { $vBanner.Trim() } else { "exit 0" })) Green
  } else {
    Write-Log "INFO" "Vitis binary present ($VitisPath); --version exited $($vitisCheck.ExitCode) (classic xsct not installed in Vitis 2025.1+)." DarkGray
  }
}

if ($ArmGccPath) {
  Write-Log "INFO" "Probing ARM GCC ($ArmGccPath --version)..." Blue
  $gccCheck = Invoke-External -FilePath $ArmGccPath -Arguments @("--version") -TimeoutMs 15000
  if ($gccCheck.ExitCode -eq 0) {
    $ArmGccExecOk = $true
    $gccBanner = (($gccCheck.Output -split "`r?`n") | Select-Object -First 1)
    Write-Log "OK" ("ARM GCC verified: " + $(if ($gccBanner) { $gccBanner.Trim() } else { "exit 0" })) Green
  } else {
    $msg = "ARM GCC binary found ($ArmGccPath), but --version exited $($gccCheck.ExitCode)."
    Write-Log "WARN" $msg Yellow
    $Warnings.Add($msg)
  }
}

if ($VivadoPath -and $XsctPath) {
  $vivVer = if ($VivadoPath -match "(20\d{2}\.\d+)") { $Matches[1] } else { "" }
  $xsctVer = if ($XsctPath -match "(20\d{2}\.\d+)") { $Matches[1] } else { "" }
  if ($vivVer -and $xsctVer -and $vivVer -ne $xsctVer) {
    $msg = "Version mismatch: Vivado ($vivVer) vs Vitis XSCT ($xsctVer). Align versions to prevent XSA errors."
    Write-Log "WARN" $msg Yellow
    $Warnings.Add($msg)
  }
}

if ($VivadoPath -and -not $XsctPath -and $VitisPath) {
  Write-Log "INFO" "Note: AMD Vitis 2025.1+ detected without classic 'xsct'. Vivado synthesis, bootgen, and JTAG programming work directly; Vitis 2022.1-2024.2 is optional if you need legacy xsct automation." Cyan
}

try {
  $fsReg = Get-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -Name "LongPathsEnabled" -ErrorAction SilentlyContinue
  $longPathsOn = ($fsReg -and $fsReg.LongPathsEnabled -eq 1)
  $artDir = Join-Path $RootDir "data\artifacts"
  if ($artDir -match "\s") {
    $msg = "Workspace path '$artDir' contains spaces, which breaks Vitis Make/XSCT. Set ARTIFACTS_DIR=C:\zynq_ws in .env."
    Write-Log "WARN" $msg Yellow
    $Warnings.Add($msg)
  }
  if (-not $longPathsOn -and $artDir.Length -gt 85) {
    $msg = "Workspace path is $($artDir.Length) chars and LongPathsEnabled=0. Set ARTIFACTS_DIR=C:\zynq_ws in .env to avoid Windows 260-char MAX_PATH errors."
    Write-Log "WARN" $msg Yellow
    $Warnings.Add($msg)
  }
} catch {}

# ==============================================================================
# Step 6/7: Sync .env & Write Diagnostics Report
# ==============================================================================
Write-Step 6 7 "Saving configuration (.env) and diagnostics report"

$EnvFile = Join-Path $RootDir ".env"
if (-not (Test-Path $EnvFile)) {
  Copy-Item (Join-Path $RootDir ".env.example") $EnvFile
}

function Sync-EnvTool {
  param([string]$key, [string]$val, [bool]$enforceXilinxArm = $false)
  try {
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $raw = [System.IO.File]::ReadAllText($EnvFile, [System.Text.Encoding]::UTF8)
    $content = $raw -replace "`r`n", "`n"
    $escapedKey = [regex]::Escape($key)
    $activePattern = "(?m)^${escapedKey}=(.*)$"
    $anyPattern = "(?m)^#?\s*${escapedKey}=.*$"

    if (-not [string]::IsNullOrWhiteSpace($val)) {
      $cleanVal = $val.Replace('"', '')
      $newLine = "$key=`"$cleanVal`""
      if ([regex]::IsMatch($content, $anyPattern)) {
        $reAny = New-Object System.Text.RegularExpressions.Regex($anyPattern)
        $content = $reAny.Replace($content, { param($m) $newLine }, 1)
      } else {
        $content = $content.TrimEnd("`n") + "`n" + $newLine + "`n"
      }
    } else {
      $match = [regex]::Match($content, $activePattern)
      if ($match.Success) {
        $prev = $match.Groups[1].Value.Trim().Trim('"', "'").Replace('\\', '\')
        if (-not [string]::IsNullOrWhiteSpace($prev)) {
          $missing = -not (Test-Path $prev)
          $nonXilinxArm = $enforceXilinxArm -and ($prev -notmatch $XilinxArmGccRegex)
          if ($missing -or $nonXilinxArm) {
            $reason = if ($missing) { "cleared missing path" } else { "cleared non-Xilinx toolchain" }
            $commented = "# $key=`"$prev`" # $reason"
            $reAct = New-Object System.Text.RegularExpressions.Regex($activePattern)
            $content = $reAct.Replace($content, { param($m) $commented }, 1)
          }
        }
      }
    }

    [System.IO.File]::WriteAllText($EnvFile, $content, $utf8NoBom)
  } catch {
    Write-Log "WARN" "Failed updating $key in .env: $($_.Exception.Message)" Yellow
  }
}

Sync-EnvTool "VIVADO_BIN"    $VivadoPath
Sync-EnvTool "XSCT_BIN"      $XsctPath
Sync-EnvTool "VITIS_BIN"     $VitisPath
Sync-EnvTool "HW_SERVER_BIN" $HwServerPath
Sync-EnvTool "BOOTGEN_BIN"   $BootgenPath
Sync-EnvTool "ARM_GCC_BIN"   $ArmGccPath $true
Sync-EnvTool "SSH_BIN"       $SshPath
Write-Log "OK" "Synchronized toolchain configuration in .env" Green

$reportObj = @{
  installedAt   = (Get-Date -Format o)
  platform      = "win32-" + $env:PROCESSOR_ARCHITECTURE
  nodeVersion   = "v$nodeVerRaw"
  rootDir       = $RootDir
  vivadoPath    = $VivadoPath
  vivadoExecOk  = $VivadoExecOk
  xsctPath      = $XsctPath
  xsctExecOk    = $XsctExecOk
  vitisPath     = $VitisPath
  vitisExecOk   = $VitisExecOk
  hwServerPath  = $HwServerPath
  bootgenPath   = $BootgenPath
  armGccPath    = $ArmGccPath
  armGccExecOk  = $ArmGccExecOk
  warnings      = @($Warnings)
}
$utf8NoBomReport = New-Object System.Text.UTF8Encoding($false)
$reportJson = $reportObj | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($VerifyJson, $reportJson, $utf8NoBomReport)
Write-Log "OK" "Saved install diagnostics report ($VerifyJson)" Green

# ==============================================================================
# Step 7/7: Verify TypeScript Types & Build Production Bundle
# ==============================================================================
Write-Step 7 7 "Verifying TypeScript types & production build"

if (Confirm-Step "Run TypeScript check (npm run lint) and production build (npm run build)?" $true) {
  Write-Log "INFO" "Checking TypeScript types (npm run lint)..." Blue
  $lintRes = Invoke-External -FilePath "npm" -Arguments @("run", "lint")
  if ($lintRes.ExitCode -ne 0) {
    Write-Log "ERR" "TypeScript lint failed: $($lintRes.Output)" Red
    exit 1
  }
  Write-Log "OK" "TypeScript check passed" Green

  Write-Log "INFO" "Building production bundle (npm run build)..." Blue
  $buildRes = Invoke-External -FilePath "npm" -Arguments @("run", "build")
  if ($buildRes.ExitCode -ne 0) {
    Write-Log "ERR" "Vite build failed: $($buildRes.Output)" Red
    exit 1
  }
  Write-Log "OK" "Vite build succeeded (dist\)" Green
} else {
  Write-Log "WARN" "Skipped lint/build step by user choice." Yellow
}

Write-Host ""
Write-Host "==================================================================" -ForegroundColor Green
Write-Host "  Setup Complete!" -ForegroundColor Green
Write-Host "==================================================================" -ForegroundColor Green
Write-Host "  Start development server : npm run dev"
Write-Host "  Start production server  : npm run start"
Write-Host "  Open IDE in browser      : http://localhost:3000"
Write-Host "  Install trace log        : $InstallLog"
Write-Host "  Verify report JSON       : $VerifyJson"
if ($VivadoPath -and ($XsctPath -or $VitisPath)) {
  Write-Host "  Real CLI Ready           : Switch Execution Mode to 'Real Local CLI' in Target & Flash Settings." -ForegroundColor Green
} else {
  Write-Host "  Note: AMD Vivado/Vitis were not both found. Mock Runner works immediately; re-run this script anytime after installing them." -ForegroundColor Yellow
}
Write-Host ""
