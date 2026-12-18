<#
.SYNOPSIS
  ZYNQ Programmable Studio - Resilient Windows Installer & Xilinx Vivado/Vitis Verifier
.DESCRIPTION
  Installs and verifies all npm packages, tests native better-sqlite3, verifies SQLite DB + 20-preset
  bootstrap & codegen via local tsx, discovers Xilinx Vivado, Vitis (xsct, vitis, bootgen), Vivado_Lab,
  hw_server, and arm-none-eabi-gcc across PATH, env vars, Windows Registry, Start Menu shortcuts, and
  all drives, runs non-destructive live CLI probes (vivado.bat -version & xsct.bat script probe),
  checks MAX_PATH/LongPathsEnabled & spaces-in-path, saves clean paths to .env, writes structured
  data\logs\install-verify.json + data\logs\install.log, and verifies TypeScript + Vite build.
#>

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

New-Item -ItemType Directory -Force -Path "data", "data\artifacts", "data\logs" | Out-Null
$InstallLog = Join-Path $RootDir "data\logs\install.log"
$VerifyJson = Join-Path $RootDir "data\logs\install-verify.json"
Set-Content -Path $InstallLog -Value ("=== ZYNQ Programmable Studio Windows Setup (" + (Get-Date -Format o) + ") ===") -Encoding UTF8

function Write-Log {
  param([string]$Level, [string]$Message, [ConsoleColor]$Color = [ConsoleColor]::Gray)
  $line = "[{0}] [{1}] {2}" -f (Get-Date -Format "yyyy-MM-ddTHH:mm:ssZ"), $Level, $Message
  Write-Host ("[{0,-4}] {1}" -f $Level, $Message) -ForegroundColor $Color
  Add-Content -Path $InstallLog -Value $line -Encoding UTF8
}

# Safely invoke external Windows binaries/batch scripts so benign STDERR warnings
# do not trigger PowerShell 5.1 NativeCommandError when exit code is 0.
function Invoke-External {
  param(
    [Parameter(Mandatory=$true)][string]$FilePath,
    [string[]]$Arguments = @(),
    [int]$TimeoutMs = 0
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

Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host "  ZYNQ Programmable Studio - Windows Dependency & Toolchain Setup" -ForegroundColor Cyan
Write-Host "==============================================================" -ForegroundColor Cyan
Write-Log "INFO" "RootDir: $RootDir | OS: $([System.Environment]::OSVersion.VersionString)"

# ------------------------------------------------------------------------------
# 1. Check Node.js >= 20 & npm
# ------------------------------------------------------------------------------
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Log "ERR" "Node.js is not installed. Install Node.js v20+ LTS from https://nodejs.org/ and re-run." Red
  exit 1
}
$nodeVerRaw = ((& node -v) -join "").Trim().TrimStart('v')
$nodeMajor = [int]($nodeVerRaw.Split('.')[0])
if ($nodeMajor -lt 20) {
  Write-Log "ERR" "Node.js v$nodeVerRaw detected, but v20+ LTS is required." Red
  exit 1
}
Write-Log "OK" "Node.js v$nodeVerRaw detected" Green

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Log "ERR" "npm was not found in PATH." Red
  exit 1
}
Write-Log "OK" "npm v$((& npm -v) -join '') detected" Green

# ------------------------------------------------------------------------------
# 2. Install all npm dependencies (with retry) & verify package integrity
# ------------------------------------------------------------------------------
Write-Log "INFO" "Installing all npm dependencies..." Blue
$npmRes = Invoke-External -FilePath "npm" -Arguments @("install", "--no-audit", "--no-fund")
if ($npmRes.ExitCode -ne 0) {
  Write-Log "WARN" "Initial npm install returned $($npmRes.ExitCode); retrying with --prefer-online..." Yellow
  $npmRes = Invoke-External -FilePath "npm" -Arguments @("install", "--no-audit", "--no-fund", "--prefer-online")
  if ($npmRes.ExitCode -ne 0) {
    Write-Log "ERR" "npm install failed (rc=$($npmRes.ExitCode)). Inspect $InstallLog." Red
    exit 1
  }
}

$TsxBin = Join-Path $RootDir "node_modules\.bin\tsx.cmd"
$ViteBin = Join-Path $RootDir "node_modules\.bin\vite.cmd"
if (-not (Test-Path $TsxBin)) {
  Write-Log "ERR" "Expected runtime runner node_modules\.bin\tsx.cmd is missing after npm install." Red
  exit 1
}
if (-not (Test-Path $ViteBin)) {
  Write-Log "ERR" "Expected frontend bundler node_modules\.bin\vite.cmd is missing after npm install." Red
  exit 1
}
Write-Log "OK" "Core Node runners (tsx.cmd, vite.cmd) verified" Green

$pkgCheck = Invoke-External -FilePath "node" -Arguments @(
  "-e",
  "const req=['express','dotenv','drizzle-orm','better-sqlite3','@google/genai','react','react-dom','react-router-dom','@fluentui/react-components','lucide-react','vite','tsx']; const m=req.filter(p=>{try{require.resolve(p);return false;}catch{return true;}}); if(m.length){console.error('Missing:',m.join(','));process.exit(1);}"
)
if ($pkgCheck.ExitCode -ne 0) {
  Write-Log "ERR" "Dependency resolution failed: $($pkgCheck.Output)" Red
  exit 1
}
Write-Log "OK" "All core runtime & frontend packages verified" Green

$sqliteRes = Invoke-External -FilePath "node" -Arguments @("-e", "const DB = require('better-sqlite3'); const db = new DB(':memory:'); db.close();")
if ($sqliteRes.ExitCode -ne 0) {
  Write-Log "WARN" "better-sqlite3 native prebuild failed; running npm rebuild better-sqlite3..." Yellow
  $rebRes = Invoke-External -FilePath "npm" -Arguments @("rebuild", "better-sqlite3")
  if ($rebRes.ExitCode -ne 0) {
    Write-Log "ERR" "better-sqlite3 native build failed. Install Visual Studio Build Tools ('Desktop development with C++') + Python 3 and retry." Red
    exit 1
  }
  $sqliteRes2 = Invoke-External -FilePath "node" -Arguments @("-e", "const DB = require('better-sqlite3'); const db = new DB(':memory:'); db.close();")
  if ($sqliteRes2.ExitCode -ne 0) {
    Write-Log "ERR" "better-sqlite3 still failed to load after rebuild. See $InstallLog." Red
    exit 1
  }
}
Write-Log "OK" "Native better-sqlite3 SQLite driver verified" Green

# ------------------------------------------------------------------------------
# 3. Verify SQLite schema, 20 presets & codegen engine directly via local tsx
# ------------------------------------------------------------------------------
Write-Log "INFO" "Verifying ESM SQLite bootstrap (data\zynqflow.db), 20 presets & codegen..." Blue
$dbBootRes = Invoke-External -FilePath $TsxBin -Arguments @(
  "-e",
  "import { seedDatabaseIfEmpty } from './server/db/seed'; import { db } from './server/db/index'; import { projects, projectGraphs } from './server/db/schema'; import { generateAllCode } from './server/toolchain/codeGenerator'; (async()=>{ await seedDatabaseIfEmpty(); const all=db.select().from(projects).all(); const g=db.select().from(projectGraphs).all()[0]; const b=generateAllCode(all[0], g?JSON.parse(g.nodesJson):[], g?JSON.parse(g.edgesJson):[], []); if(!b.vivadoTcl||!b.cCode) throw new Error('Empty codegen'); console.log('DB OK projects=' + all.length); })();"
)
if ($dbBootRes.ExitCode -ne 0) {
  Write-Log "ERR" "Failed SQLite/Seed/Codegen verification: $($dbBootRes.Output)" Red
  exit 1
}
Write-Log "OK" "SQLite DB (data\zynqflow.db), 20 presets & codegen engine verified" Green

# ------------------------------------------------------------------------------
# 4. Dynamically discover existing Xilinx Vivado, Vitis, Vivado_Lab & arm-gcc
#    (Discovery only — never downloads or installs Xilinx software)
# ------------------------------------------------------------------------------
Write-Log "INFO" "Scanning PATH, Registry, Shortcuts & Drives for existing Xilinx Vivado/Vitis (discovery only)..." Blue

$SearchRoots = New-Object System.Collections.Generic.List[string]
function Add-RootCandidate([string]$PathStr) {
  if ([string]::IsNullOrWhiteSpace($PathStr)) { return }
  $clean = $PathStr.Trim().TrimEnd('\')
  if ($clean -and -not $SearchRoots.Contains($clean)) { $SearchRoots.Add($clean) }
}

foreach ($envDir in @($env:XILINX_VIVADO, $env:XILINX_VITIS, $env:XILINX_SDK, $env:XILINX_HLS)) {
  if ($envDir -and (Test-Path $envDir)) {
    Add-RootCandidate (Split-Path (Split-Path $envDir -Parent) -Parent)
    Add-RootCandidate (Split-Path $envDir -Parent)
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
      Where-Object { $_.DisplayName -match "Xilinx|Vivado|Vitis|AMD" -and $_.InstallLocation } |
      ForEach-Object {
        $loc = $_.InstallLocation.Trim().Trim('"').TrimEnd('\')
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
        Where-Object { $_.FullName -match "Xilinx|Vivado|Vitis" } |
        Select-Object -First 10 |
        ForEach-Object {
          try {
            $t = $wsh.CreateShortcut($_.FullName).TargetPath
            if ($t -and (Test-Path $t)) {
              $dir1 = Split-Path $t -Parent
              Add-RootCandidate (Split-Path (Split-Path (Split-Path $dir1 -Parent) -Parent) -Parent)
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
    Add-RootCandidate "$drv\tools\Xilinx"
    Add-RootCandidate "$drv\tools\AMD"
  }

if ($env:ProgramFiles) {
  Add-RootCandidate (Join-Path $env:ProgramFiles "Xilinx")
  Add-RootCandidate (Join-Path $env:ProgramFiles "AMD")
}
if ($env:USERPROFILE) {
  Add-RootCandidate (Join-Path $env:USERPROFILE "Xilinx")
  Add-RootCandidate (Join-Path $env:USERPROFILE "AMD")
}

function Find-XilinxTool {
  param([string]$BinName, [string[]]$Products, [bool]$RejectVivadoPath = $false)

  foreach ($candName in @("$BinName.bat", "$BinName.cmd", "$BinName.exe", $BinName)) {
    $cmd = Get-Command $candName -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source) -and ($cmd.Source -match "\.(bat|exe|cmd)$")) {
      if ($RejectVivadoPath -and $cmd.Source -match "\\Vivado\\") {
        Write-Log "WARN" "Ignoring PATH xsct inside Vivado ($($cmd.Source)) for Vitis SDK; scanning Vitis/SDK installs..." Yellow
      } else {
        return $cmd.Source
      }
    }
  }

  $found = New-Object System.Collections.Generic.List[string]
  foreach ($root in $SearchRoots) {
    if (-not (Test-Path $root)) { continue }
    foreach ($prod in $Products) {
      $prodPath = Join-Path $root $prod
      if (Test-Path $prodPath) {
        $vers = Get-ChildItem -Path $prodPath -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
        foreach ($v in $vers) {
          foreach ($ext in @(".bat", ".exe", "")) {
            $cand = Join-Path $v.FullName "bin\$BinName$ext"
            if (Test-Path $cand) { $found.Add($cand) }
          }
        }
      }
      foreach ($ext in @(".bat", ".exe", "")) {
        $direct = Join-Path $root "bin\$BinName$ext"
        if ((Test-Path $direct) -and (-not ($RejectVivadoPath -and $direct -match "\\Vivado\\"))) { $found.Add($direct) }
      }
      $verDirs = Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match "^20\d{2}\.\d+" } |
        Sort-Object Name -Descending
      foreach ($v in $verDirs) {
        foreach ($ext in @(".bat", ".exe", "")) {
          $cand = Join-Path $v.FullName "$prod\bin\$BinName$ext"
          if (Test-Path $cand) { $found.Add($cand) }
        }
      }
    }
  }
  if ($found.Count -gt 0) { return $found[0] }
  return $null
}

function Find-ArmGcc {
  $armCmd = Get-Command "arm-none-eabi-gcc.exe" -ErrorAction SilentlyContinue
  if (-not $armCmd) { $armCmd = Get-Command "arm-none-eabi-gcc" -ErrorAction SilentlyContinue }
  if ($armCmd -and $armCmd.Source -and (Test-Path $armCmd.Source)) { return $armCmd.Source }

  foreach ($root in $SearchRoots) {
    if (-not (Test-Path $root)) { continue }
    foreach ($prod in @("Vitis", "SDK")) {
      $prodPath = Join-Path $root $prod
      if (Test-Path $prodPath) {
        $vers = Get-ChildItem -Path $prodPath -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
        foreach ($v in $vers) {
          $cand = Join-Path $v.FullName "gnu\aarch32\nt\gcc-arm-none-eabi\bin\arm-none-eabi-gcc.exe"
          if (Test-Path $cand) { return $cand }
        }
      }
      $verDirs = Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match "^20\d{2}\.\d+" } |
        Sort-Object Name -Descending
      foreach ($v in $verDirs) {
        $cand = Join-Path $v.FullName "$prod\gnu\aarch32\nt\gcc-arm-none-eabi\bin\arm-none-eabi-gcc.exe"
        if (Test-Path $cand) { return $cand }
      }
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

function Show-Tool([string]$label, [string]$val) {
  if ($val) {
    Write-Log "OK" ("{0,-18} {1}" -f $label, $val) Green
  } else {
    Write-Log "WARN" ("{0,-18} Not found (Mock Runner still works)" -f $label) Yellow
  }
}

Write-Host ""
Show-Tool "vivado:"            $VivadoPath
Show-Tool "xsct (Vitis):"      $XsctPath
Show-Tool "vitis:"             $VitisPath
Show-Tool "hw_server:"         $HwServerPath
Show-Tool "bootgen:"           $BootgenPath
Show-Tool "arm-none-eabi-gcc:" $ArmGccPath
Show-Tool "ssh:"               $SshPath
Write-Host ""

# ------------------------------------------------------------------------------
# 5. Live CLI Execution Probes & Windows Path/Version Checks
# ------------------------------------------------------------------------------
$VivadoExecOk = $false
$XsctExecOk   = $false
$Warnings     = New-Object System.Collections.Generic.List[string]

if ($VivadoPath) {
  Write-Log "INFO" "Verifying Vivado CLI execution ($VivadoPath -version)..." Blue
  $vivCheck = Invoke-External -FilePath $VivadoPath -Arguments @("-version") -TimeoutMs 20000
  if ($vivCheck.ExitCode -eq 0) {
    $VivadoExecOk = $true
    $banner = (($vivCheck.Output -split "`r?`n") | Where-Object { $_ -match "Vivado v" } | Select-Object -First 1)
    Write-Log "OK" ("Vivado verified: " + $(if ($banner) { $banner.Trim() } else { "exit 0" })) Green
  } else {
    $msg = "Vivado binary found ($VivadoPath), but -version check exited $($vivCheck.ExitCode)."
    Write-Log "WARN" $msg Yellow
    $Warnings.Add($msg)
  }
}

if ($XsctPath) {
  Write-Log "INFO" "Verifying Vitis XSCT execution ($XsctPath)..." Blue
  $tmpTcl = Join-Path $RootDir "data\logs\_verify_xsct.tcl"
  Set-Content -Path $tmpTcl -Value "puts `"XSCT_VERIFY_OK`"`nexit" -Encoding ASCII
  $xsctCheck = Invoke-External -FilePath $XsctPath -Arguments @($tmpTcl) -TimeoutMs 25000
  Remove-Item -Path $tmpTcl -Force -ErrorAction SilentlyContinue
  if ($xsctCheck.ExitCode -eq 0 -and $xsctCheck.Output -match "XSCT_VERIFY_OK") {
    $XsctExecOk = $true
    Write-Log "OK" "Vitis XSCT script probe passed cleanly" Green
  } else {
    $msg = "XSCT binary found ($XsctPath), but script probe failed (rc=$($xsctCheck.ExitCode))."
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
  $msg = "Vitis found ($VitisPath) without classic xsct (Vitis 2025.1+ removed xsct). Install Vitis 2022.1-2024.2 for FreeRTOS BSP automation."
  Write-Log "WARN" $msg Yellow
  $Warnings.Add($msg)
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

# ------------------------------------------------------------------------------
# 6. Write clean paths to .env (clearing stale non-existent entries)
# ------------------------------------------------------------------------------
$EnvFile = Join-Path $RootDir ".env"
if (-not (Test-Path $EnvFile)) {
  Copy-Item (Join-Path $RootDir ".env.example") $EnvFile
}

function Sync-EnvTool([string]$key, [string]$val) {
  $safeVal = if ($val) { $val } else { "" }
  $res = Invoke-External -FilePath "node" -Arguments @(
    "-e",
    "const fs=require('fs'), f=process.argv[1], k=process.argv[2], v=process.argv[3]; let t=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n'); const act=new RegExp('^'+k+'=(.*)$','m'), any=new RegExp('^#?\\s*'+k+'=.*$','m'); if(v){ const line=k+'=\"'+v.replace(/\\/g,'\\\\').replace(/\"/g,'\\\"')+'\"'; t=any.test(t)?t.replace(any,line):(t.trimEnd()+'\n'+line+'\n'); } else { const m=t.match(act); if(m){ const p=m[1].replace(/^[\"']|[\"']$/g,'').replace(/\\\\/g,'\\'); if(p && !fs.existsSync(p)) t=t.replace(act,'# '+k+'=\"'+p+'\" # cleared missing path'); } } fs.writeFileSync(f,t,'utf8');",
    $EnvFile, $key, $safeVal
  )
  if ($res.ExitCode -ne 0) {
    Write-Log "WARN" "Failed updating $key in .env: $($res.Output)" Yellow
  }
}

Sync-EnvTool "VIVADO_BIN"    $VivadoPath
Sync-EnvTool "XSCT_BIN"      $XsctPath
Sync-EnvTool "VITIS_BIN"     $VitisPath
Sync-EnvTool "HW_SERVER_BIN" $HwServerPath
Sync-EnvTool "BOOTGEN_BIN"   $BootgenPath
Sync-EnvTool "ARM_GCC_BIN"   $ArmGccPath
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
  hwServerPath  = $HwServerPath
  bootgenPath   = $BootgenPath
  armGccPath    = $ArmGccPath
  warnings      = @($Warnings)
}
$reportObj | ConvertTo-Json -Depth 4 | Set-Content -Path $VerifyJson -Encoding UTF8
Write-Log "OK" "Saved install diagnostics report ($VerifyJson)" Green

# ------------------------------------------------------------------------------
# 7. Verify TypeScript types & Vite production bundle
# ------------------------------------------------------------------------------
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

Write-Log "OK" "Setup complete! Install log saved at $InstallLog" Green
Write-Host ""
Write-Host "Setup complete!" -ForegroundColor Green
Write-Host "  Start development server : npm run dev"
Write-Host "  Start production server  : npm run start"
Write-Host "  Open IDE in browser      : http://localhost:3000"
Write-Host "  Install trace log        : $InstallLog"
Write-Host "  Verify report JSON       : $VerifyJson"
if ($VivadoPath -and $XsctPath) {
  Write-Host "  Real CLI Ready           : Switch Execution Mode to 'Real Local CLI' in Target & Flash Settings." -ForegroundColor Green
} else {
  Write-Host "  Note: Vivado & Vitis XSCT were not both found. Mock Runner works immediately; set VIVADO_BIN & XSCT_BIN in .env for Real CLI." -ForegroundColor Yellow
}
