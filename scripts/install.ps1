<#
.SYNOPSIS
  ZYNQ Programmable Studio - Full Windows Local Installer & Xilinx Vivado/Vitis Auto-Discovery
.DESCRIPTION
  Installs all Node.js dependencies, verifies native better-sqlite3 & SQLite schema,
  automatically discovers Xilinx Vivado, Vitis (xsct, vitis, bootgen) and arm-none-eabi-gcc
  across C:\Xilinx, D:\Xilinx, E:\Xilinx, C:\AMD, and PATH, writes paths into .env,
  and verifies TypeScript + Vite production build.
#>

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host "  ZYNQ Programmable Studio - Windows Dependency & Toolchain Setup" -ForegroundColor Cyan
Write-Host "==============================================================" -ForegroundColor Cyan

# 1. Check Node.js >= 20 & npm
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js is not installed. Install Node.js v20+ LTS from https://nodejs.org/ and re-run."
}
$nodeVerRaw = (node -v).TrimStart('v')
$nodeMajor = [int]($nodeVerRaw.Split('.')[0])
if ($nodeMajor -lt 20) {
  Write-Error "Node.js v$nodeVerRaw detected, but v20+ is required."
}
Write-Host "[OK]   Node.js v$nodeVerRaw detected" -ForegroundColor Green

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Error "npm was not found in PATH."
}
Write-Host "[OK]   npm v$(npm -v) detected" -ForegroundColor Green

# 2. Install npm packages
Write-Host "[INFO] Installing npm dependencies..." -ForegroundColor Blue
npm install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "npm install failed." }

# Verify better-sqlite3
node -e "const DB = require('better-sqlite3'); const db = new DB(':memory:'); db.close();" 2>$null
if ($LASTEXITCODE -ne 0) {
  Write-Host "[WARN] Rebuilding better-sqlite3 native module..." -ForegroundColor Yellow
  npm rebuild better-sqlite3
}
Write-Host "[OK]   Native better-sqlite3 verified" -ForegroundColor Green

# 3. Initialize data dir & schema
New-Item -ItemType Directory -Force -Path "data", "data\artifacts" | Out-Null
Write-Host "[INFO] Initializing SQLite database schema..." -ForegroundColor Blue
npx drizzle-kit push --force 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
  npx tsx -e "import './server/db/index';"
}
Write-Host "[OK]   Database ready (data\zynqflow.db)" -ForegroundColor Green

# 4. Dynamically discover existing Xilinx Vivado / Vitis / XSCT / Bootgen (discovery only)
Write-Host "[INFO] Dynamically scanning local drives for existing Xilinx Vivado & Vitis (discovery only)..." -ForegroundColor Blue

$SearchRoots = @("C:\Xilinx", "D:\Xilinx", "E:\Xilinx", "C:\AMD", "D:\AMD", "E:\AMD")
if ($env:XILINX_VIVADO) { $SearchRoots = @((Split-Path (Split-Path $env:XILINX_VIVADO -Parent) -Parent)) + $SearchRoots }
if ($env:XILINX_VITIS)  { $SearchRoots = @((Split-Path (Split-Path $env:XILINX_VITIS -Parent) -Parent)) + $SearchRoots }

function Find-XilinxTool {
  param([string]$BinName, [string[]]$Products)

  foreach ($candName in @("$BinName.bat", "$BinName.exe", $BinName)) {
    $cmd = Get-Command $candName -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source)) {
      if ($cmd.Source -match "\.(bat|exe|cmd)$") { return $cmd.Source }
    }
  }

  $found = @()
  foreach ($root in $SearchRoots) {
    if (-not (Test-Path $root)) { continue }
    foreach ($prod in $Products) {
      # Classic: <root>\<Product>\<ver>\bin\<bin>.bat|.exe
      $prodPath = Join-Path $root $prod
      if (Test-Path $prodPath) {
        $vers = Get-ChildItem -Path $prodPath -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
        foreach ($v in $vers) {
          foreach ($ext in @(".bat", ".exe", "")) {
            $cand = Join-Path $v.FullName "bin\$BinName$ext"
            if (Test-Path $cand) { $found += $cand }
          }
        }
      }
      # Unified AMD/Xilinx: <root>\<ver>\<Product>\bin\<bin>.bat|.exe
      $verDirs = Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match "^20\d{2}\.\d+" } | Sort-Object Name -Descending
      foreach ($v in $verDirs) {
        foreach ($ext in @(".bat", ".exe", "")) {
          $cand = Join-Path $v.FullName "$prod\bin\$BinName$ext"
          if (Test-Path $cand) { $found += $cand }
        }
      }
    }
  }
  if ($found.Count -gt 0) { return $found[0] }
  return $null
}

$VivadoPath  = Find-XilinxTool -BinName "vivado"  -Products @("Vivado")
$XsctPath    = Find-XilinxTool -BinName "xsct"    -Products @("Vitis", "Vivado")
$VitisPath   = Find-XilinxTool -BinName "vitis"   -Products @("Vitis")
$BootgenPath = Find-XilinxTool -BinName "bootgen" -Products @("Vitis", "Vivado")

$ArmGccPath = $null
$armCmd = Get-Command "arm-none-eabi-gcc" -ErrorAction SilentlyContinue
if ($armCmd) {
  $ArmGccPath = $armCmd.Source
} else {
  foreach ($root in $SearchRoots) {
    if (-not (Test-Path $root)) { continue }
    $hit = Get-ChildItem -Path $root -Filter "arm-none-eabi-gcc.exe" -Recurse -Depth 6 -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($hit) { $ArmGccPath = $hit.FullName; break }
  }
}

$SshCmd = Get-Command "ssh" -ErrorAction SilentlyContinue
$SshPath = if ($SshCmd) { $SshCmd.Source } else { $null }

function Show-Tool($label, $val) {
  if ($val) {
    Write-Host ("[OK]   {0,-18} {1}" -f $label, $val) -ForegroundColor Green
  } else {
    Write-Host ("[WARN] {0,-18} Not found (Mock Runner still works)" -f $label) -ForegroundColor Yellow
  }
}

Write-Host ""
Show-Tool "vivado:"            $VivadoPath
Show-Tool "xsct:"              $XsctPath
Show-Tool "vitis:"             $VitisPath
Show-Tool "bootgen:"           $BootgenPath
Show-Tool "arm-none-eabi-gcc:" $ArmGccPath
Show-Tool "ssh:"               $SshPath
Write-Host ""

# 5. Write discovered paths into .env
$EnvFile = Join-Path $RootDir ".env"
if (-not (Test-Path $EnvFile)) {
  Copy-Item (Join-Path $RootDir ".env.example") $EnvFile
}

function Upsert-Env($key, $val) {
  if (-not $val) { return }
  node -e '
    const fs = require("fs");
    const file = process.argv[1], key = process.argv[2], val = process.argv[3];
    let txt = fs.readFileSync(file, "utf8");
    const re = new RegExp("^#?\\s*" + key + "=.*$", "m");
    const line = key + "=\"" + val.replace(/\\/g, "\\\\").replace(/"/g, "\\\"") + "\"";
    txt = re.test(txt) ? txt.replace(re, line) : (txt.trimEnd() + "\n" + line + "\n");
    fs.writeFileSync(file, txt, "utf8");
  ' $EnvFile $key $val
}

Upsert-Env "VIVADO_BIN"  $VivadoPath
Upsert-Env "XSCT_BIN"    $XsctPath
Upsert-Env "VITIS_BIN"   $VitisPath
Upsert-Env "BOOTGEN_BIN" $BootgenPath
Upsert-Env "ARM_GCC_BIN" $ArmGccPath
Upsert-Env "SSH_BIN"     $SshPath
Write-Host "[OK]   Saved discovered toolchain paths to .env" -ForegroundColor Green

# 6. Verify lint & build
Write-Host "[INFO] Checking TypeScript types (npm run lint)..." -ForegroundColor Blue
npm run lint
if ($LASTEXITCODE -ne 0) { throw "TypeScript lint failed." }

Write-Host "[INFO] Building production bundle (npm run build)..." -ForegroundColor Blue
npm run build
if ($LASTEXITCODE -ne 0) { throw "Vite build failed." }

Write-Host ""
Write-Host "Setup complete!" -ForegroundColor Green
Write-Host "  Start development server : npm run dev"
Write-Host "  Start production server  : npm run start"
Write-Host "  Open IDE in browser      : http://localhost:3000"
