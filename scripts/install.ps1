<#
.SYNOPSIS
  ZYNQ Programmable Studio - Full Windows Local Installer & Xilinx Vivado/Vitis Auto-Discovery
.DESCRIPTION
  Installs all Node.js dependencies, verifies native better-sqlite3, ESM TypeScript backend runtime (tsx),
  and SQLite schema, dynamically discovers existing Xilinx Vivado, Vitis (xsct, vitis, bootgen),
  Vivado_Lab, hw_server, and arm-none-eabi-gcc across PATH, environment variables, Windows Registry,
  Start Menu shortcuts, and all local drives (discovery only — never installs Xilinx software),
  checks Windows MAX_PATH / LongPathsEnabled, saves discovered paths to .env,
  and verifies TypeScript + Vite production build.
#>

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

New-Item -ItemType Directory -Force -Path "data", "data\artifacts", "data\logs" | Out-Null
$InstallLog = Join-Path $RootDir "data\logs\install.log"
Set-Content -Path $InstallLog -Value ("=== ZYNQ Programmable Studio Windows Setup (" + (Get-Date -Format o) + ") ===") -Encoding UTF8

function Write-Log {
  param([string]$Level, [string]$Message, [ConsoleColor]$Color = [ConsoleColor]::Gray)
  $line = "[{0}] [{1}] {2}" -f (Get-Date -Format "HH:mm:ss"), $Level, $Message
  Write-Host ("[{0,-4}] {1}" -f $Level, $Message) -ForegroundColor $Color
  Add-Content -Path $InstallLog -Value $line -Encoding UTF8
}

Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host "  ZYNQ Programmable Studio - Windows Dependency & Toolchain Setup" -ForegroundColor Cyan
Write-Host "==============================================================" -ForegroundColor Cyan

# ------------------------------------------------------------------------------
# 1. Check Node.js >= 20 & npm
# ------------------------------------------------------------------------------
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Log "ERR" "Node.js is not installed. Install Node.js v20+ LTS from https://nodejs.org/ and re-run." Red
  exit 1
}
$nodeVerRaw = (node -v).TrimStart('v')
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
Write-Log "OK" "npm v$(npm -v) detected" Green

# ------------------------------------------------------------------------------
# 2. Install all npm dependencies & verify runtime toolchain (tsx, vite, better-sqlite3)
# ------------------------------------------------------------------------------
Write-Log "INFO" "Installing all npm dependencies..." Blue
npm install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) {
  Write-Log "ERR" "npm install failed. Check network or permissions and inspect $InstallLog." Red
  exit 1
}

if (-not (Test-Path (Join-Path $RootDir "node_modules\.bin\tsx.cmd"))) {
  Write-Log "ERR" "Expected runtime runner node_modules\.bin\tsx.cmd is missing after npm install." Red
  exit 1
}
if (-not (Test-Path (Join-Path $RootDir "node_modules\.bin\vite.cmd"))) {
  Write-Log "ERR" "Expected frontend bundler node_modules\.bin\vite.cmd is missing after npm install." Red
  exit 1
}
Write-Log "OK" "Core Node runners (tsx, vite) verified" Green

$oldErrPref = $ErrorActionPreference
$ErrorActionPreference = "Continue"
node -e "const DB = require('better-sqlite3'); const db = new DB(':memory:'); db.close();" 2>$null
$sqliteExit = $LASTEXITCODE
$ErrorActionPreference = $oldErrPref

if ($sqliteExit -ne 0) {
  Write-Log "WARN" "better-sqlite3 native prebuild failed; running npm rebuild better-sqlite3..." Yellow
  npm rebuild better-sqlite3
  if ($LASTEXITCODE -ne 0) {
    Write-Log "ERR" "better-sqlite3 native build failed. Install Visual Studio Build Tools ('Desktop development with C++') + Python 3 and retry." Red
    exit 1
  }
}
Write-Log "OK" "Native better-sqlite3 SQLite driver verified" Green

# ------------------------------------------------------------------------------
# 3. Verify SQLite database schema & ESM TypeScript backend boot
# ------------------------------------------------------------------------------
Write-Log "INFO" "Verifying ESM backend DB bootstrap (data\zynqflow.db)..." Blue
npx tsx -e "import './server/db/index.ts';"
if ($LASTEXITCODE -ne 0) {
  Write-Log "ERR" "Failed to initialize SQLite schema via tsx ESM loader." Red
  exit 1
}
Write-Log "OK" "SQLite database schema verified (data\zynqflow.db)" Green

# ------------------------------------------------------------------------------
# 4. Dynamically discover existing Xilinx Vivado, Vitis, Vivado_Lab & arm-gcc
#    (Discovery only — never downloads or installs Xilinx software)
# ------------------------------------------------------------------------------
Write-Log "INFO" "Dynamically scanning PATH, Registry, Shortcuts & Drives for existing Xilinx Vivado/Vitis (discovery only)..." Blue

$SearchRoots = New-Object System.Collections.Generic.List[string]

function Add-RootCandidate([string]$PathStr) {
  if ([string]::IsNullOrWhiteSpace($PathStr)) { return }
  $clean = $PathStr.Trim().TrimEnd('\')
  if ($clean -and -not $SearchRoots.Contains($clean)) {
    $SearchRoots.Add($clean)
  }
}

# A. Active Xilinx Environment Variables (if user ran settings64.bat)
foreach ($envDir in @($env:XILINX_VIVADO, $env:XILINX_VITIS, $env:XILINX_SDK, $env:XILINX_HLS)) {
  if ($envDir -and (Test-Path $envDir)) {
    Add-RootCandidate (Split-Path (Split-Path $envDir -Parent) -Parent)
    Add-RootCandidate (Split-Path $envDir -Parent)
  }
}

# B. Windows Registry Uninstall Entries (captures custom install directories!)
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

# C. Start Menu Shortcuts (.lnk) for Xilinx Design Tools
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

# D. All fixed Windows FileSystem Drives (C:\ .. Z:\) + Program Files + USERPROFILE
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
  param([string]$BinName, [string[]]$Products)

  foreach ($candName in @("$BinName.bat", "$BinName.cmd", "$BinName.exe", $BinName)) {
    $cmd = Get-Command $candName -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source)) {
      if ($cmd.Source -match "\.(bat|exe|cmd)$") { return $cmd.Source }
    }
  }

  $found = New-Object System.Collections.Generic.List[string]
  foreach ($root in $SearchRoots) {
    if (-not (Test-Path $root)) { continue }
    foreach ($prod in $Products) {
      # 1. Classic: <root>\<Product>\<ver>\bin\<bin>.bat|.exe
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
      # 2. Direct product root: <root>\bin\<bin>.bat|.exe
      foreach ($ext in @(".bat", ".exe", "")) {
        $direct = Join-Path $root "bin\$BinName$ext"
        if (Test-Path $direct) { $found.Add($direct) }
      }
      # 3. Unified AMD/Xilinx: <root>\<ver>\<Product>\bin\<bin>.bat|.exe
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
  if ($armCmd -and $armCmd.Source -and (Test-Path $armCmd.Source)) {
    return $armCmd.Source
  }

  foreach ($root in $SearchRoots) {
    if (-not (Test-Path $root)) { continue }
    foreach ($prod in @("Vitis", "SDK")) {
      # Classic: <root>\Vitis\<ver>\gnu\aarch32\nt\gcc-arm-none-eabi\bin\arm-none-eabi-gcc.exe
      $prodPath = Join-Path $root $prod
      if (Test-Path $prodPath) {
        $vers = Get-ChildItem -Path $prodPath -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
        foreach ($v in $vers) {
          $cand = Join-Path $v.FullName "gnu\aarch32\nt\gcc-arm-none-eabi\bin\arm-none-eabi-gcc.exe"
          if (Test-Path $cand) { return $cand }
        }
      }
      # Unified: <root>\<ver>\Vitis\gnu\aarch32\nt\gcc-arm-none-eabi\bin\arm-none-eabi-gcc.exe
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
$XsctPath     = Find-XilinxTool -BinName "xsct"      -Products @("Vitis", "Vivado", "SDK")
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
Show-Tool "xsct:"              $XsctPath
Show-Tool "vitis:"             $VitisPath
Show-Tool "hw_server:"         $HwServerPath
Show-Tool "bootgen:"           $BootgenPath
Show-Tool "arm-none-eabi-gcc:" $ArmGccPath
Show-Tool "ssh:"               $SshPath
Write-Host ""

# ------------------------------------------------------------------------------
# 5. Check Windows MAX_PATH & LongPathsEnabled advisory
# ------------------------------------------------------------------------------
try {
  $fsReg = Get-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -Name "LongPathsEnabled" -ErrorAction SilentlyContinue
  $longPathsOn = ($fsReg -and $fsReg.LongPathsEnabled -eq 1)
  $artDir = Join-Path $RootDir "data\artifacts"
  if (-not $longPathsOn -and $artDir.Length -gt 85) {
    Write-Log "WARN" "Workspace path is $($artDir.Length) chars and Windows LongPathsEnabled is 0. Deep Vivado/Vitis builds can hit 260-char MAX_PATH; set ARTIFACTS_DIR=C:\zynq_ws in .env if needed." Yellow
  }
} catch {}

# ------------------------------------------------------------------------------
# 6. Write discovered paths safely into .env (CRLF-safe)
# ------------------------------------------------------------------------------
$EnvFile = Join-Path $RootDir ".env"
if (-not (Test-Path $EnvFile)) {
  Copy-Item (Join-Path $RootDir ".env.example") $EnvFile
}

function Upsert-Env([string]$key, [string]$val) {
  if (-not $val) { return }
  node -e '
    const fs = require("fs");
    const file = process.argv[1], key = process.argv[2], val = process.argv[3];
    let txt = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const re = new RegExp("^#?\\s*" + key + "=.*$", "m");
    const line = key + "=\"" + val.replace(/\\/g, "\\\\").replace(/"/g, "\\\"") + "\"";
    txt = re.test(txt) ? txt.replace(re, line) : (txt.trimEnd() + "\n" + line + "\n");
    fs.writeFileSync(file, txt, "utf8");
  ' $EnvFile $key $val
}

Upsert-Env "VIVADO_BIN"    $VivadoPath
Upsert-Env "XSCT_BIN"      $XsctPath
Upsert-Env "VITIS_BIN"     $VitisPath
Upsert-Env "HW_SERVER_BIN" $HwServerPath
Upsert-Env "BOOTGEN_BIN"   $BootgenPath
Upsert-Env "ARM_GCC_BIN"   $ArmGccPath
Upsert-Env "SSH_BIN"       $SshPath
Write-Log "OK" "Saved discovered toolchain paths to .env" Green

# ------------------------------------------------------------------------------
# 7. Verify TypeScript types & Vite production bundle
# ------------------------------------------------------------------------------
Write-Log "INFO" "Checking TypeScript types (npm run lint)..." Blue
npm run lint
if ($LASTEXITCODE -ne 0) {
  Write-Log "ERR" "TypeScript lint failed." Red
  exit 1
}

Write-Log "INFO" "Building production bundle (npm run build)..." Blue
npm run build
if ($LASTEXITCODE -ne 0) {
  Write-Log "ERR" "Vite build failed." Red
  exit 1
}

Write-Log "OK" "Setup complete! Install log saved at $InstallLog" Green
Write-Host ""
Write-Host "Setup complete!" -ForegroundColor Green
Write-Host "  Start development server : npm run dev"
Write-Host "  Start production server  : npm run start"
Write-Host "  Open IDE in browser      : http://localhost:3000"
Write-Host "  Install trace log        : $InstallLog"
if ($VivadoPath -and $XsctPath) {
  Write-Host "  Real CLI Ready           : Switch Execution Mode to 'Real Local CLI' in Target & Flash Settings." -ForegroundColor Green
} else {
  Write-Host "  Note: Vivado/XSCT not found automatically. Set VIVADO_BIN / XSCT_BIN in .env if installed elsewhere." -ForegroundColor Yellow
}
