#!/usr/bin/env bash
set -Eeuo pipefail

# ==============================================================================
# ZYNQ Programmable Studio — Resilient Installer, Dependency & Xilinx Verification
# Supports: Ubuntu / Debian / Arch / Fedora / macOS / WSL2
# ==============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

mkdir -p data data/artifacts data/logs
INSTALL_LOG="$ROOT_DIR/data/logs/install.log"
VERIFY_JSON="$ROOT_DIR/data/logs/install-verify.json"
: > "$INSTALL_LOG"

BLUE='\033[0;34m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BOLD='\033[1m'
NC='\033[0m'

log_write() { printf '[%s] [%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" >> "$INSTALL_LOG"; }
log_info()  { echo -e "${BLUE}[INFO]${NC}  $*"; log_write "INFO" "$*"; }
log_ok()    { echo -e "${GREEN}[OK]${NC}    $*"; log_write "OK" "$*"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC}  $*"; log_write "WARN" "$*"; }
log_err()   { echo -e "${RED}[ERR]${NC}   $*"; log_write "ERR" "$*"; }

on_err() {
  local line_no="$1"
  local cmd="$2"
  log_err "Installer aborted at line $line_no while executing: $cmd"
  echo -e "${RED}See full trace log at: $INSTALL_LOG${NC}"
}
trap 'on_err "$LINENO" "$BASH_COMMAND"' ERR

run_with_timeout() {
  local secs="$1"
  shift
  if command -v timeout >/dev/null 2>&1; then
    timeout "${secs}s" "$@"
  else
    "$@"
  fi
}

echo -e "${BOLD}==============================================================${NC}"
echo -e "${BOLD}  ZYNQ Programmable Studio — Full Dependency & Toolchain Setup${NC}"
echo -e "${BOLD}==============================================================${NC}"
log_write "INFO" "Host: $(uname -a)"
log_write "INFO" "RootDir: $ROOT_DIR"

# ------------------------------------------------------------------------------
# 1. Check Node.js >= 20, npm, and system build tools
# ------------------------------------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  log_err "Node.js is not installed. Install Node.js v20+ LTS (https://nodejs.org/) and re-run."
  exit 1
fi

NODE_VER_RAW="$(node -v | sed 's/^v//')"
NODE_MAJOR="${NODE_VER_RAW%%.*}"
if [ "$NODE_MAJOR" -lt 20 ]; then
  log_err "Node.js v$NODE_VER_RAW detected, but v20+ LTS is required."
  exit 1
fi
log_ok "Node.js v$NODE_VER_RAW detected ($(command -v node))"

if ! command -v npm >/dev/null 2>&1; then
  log_err "npm not found in PATH."
  exit 1
fi
log_ok "npm v$(npm -v) detected"

MISSING_SYS_TOOLS=()
command -v python3 >/dev/null 2>&1 || MISSING_SYS_TOOLS+=("python3")
command -v make >/dev/null 2>&1 || MISSING_SYS_TOOLS+=("make")
if ! command -v g++ >/dev/null 2>&1 && ! command -v clang++ >/dev/null 2>&1; then
  MISSING_SYS_TOOLS+=("g++")
fi
if [ "${#MISSING_SYS_TOOLS[@]}" -gt 0 ]; then
  log_warn "Optional native C++ tools missing (${MISSING_SYS_TOOLS[*]}). Prebuilt better-sqlite3 will be used if available."
fi

# ------------------------------------------------------------------------------
# 2. Install all Node.js dependencies (with automatic retry) & verify integrity
# ------------------------------------------------------------------------------
log_info "Installing all npm dependencies..."
if ! npm install --no-audit --no-fund >> "$INSTALL_LOG" 2>&1; then
  log_warn "Initial npm install failed; retrying with --prefer-online..."
  npm install --no-audit --no-fund --prefer-online 2>&1 | tee -a "$INSTALL_LOG"
fi

if [ ! -x "$ROOT_DIR/node_modules/.bin/tsx" ]; then
  log_err "Expected runtime runner node_modules/.bin/tsx is missing after npm install."
  exit 1
fi
if [ ! -x "$ROOT_DIR/node_modules/.bin/vite" ]; then
  log_err "Expected frontend bundler node_modules/.bin/vite is missing after npm install."
  exit 1
fi

log_info "Verifying all critical Node packages resolve cleanly..."
node -e '
  const required = [
    "express",
    "dotenv",
    "drizzle-orm",
    "better-sqlite3",
    "@google/genai",
    "react",
    "react-dom",
    "react-router-dom",
    "@fluentui/react-components",
    "lucide-react",
    "vite",
    "tsx"
  ];
  const missing = [];
  for (const pkg of required) {
    try { require.resolve(pkg); } catch { missing.push(pkg); }
  }
  if (missing.length > 0) {
    console.error("Missing npm packages:", missing.join(", "));
    process.exit(1);
  }
'
log_ok "All core runtime & frontend packages verified"

if node -e "const DB = require('better-sqlite3'); const db = new DB(':memory:'); db.close();" >/dev/null 2>&1; then
  log_ok "Native better-sqlite3 SQLite module verified"
else
  log_warn "better-sqlite3 prebuilt binary failed; rebuilding native C++ binding..."
  if ! npm rebuild better-sqlite3 2>&1 | tee -a "$INSTALL_LOG"; then
    log_err "better-sqlite3 native rebuild failed. Install build tools: Ubuntu/Debian -> 'sudo apt install build-essential python3'; Fedora -> 'sudo dnf install gcc-c++ make python3'; macOS -> 'xcode-select --install'."
    exit 1
  fi
  node -e "const DB = require('better-sqlite3'); const db = new DB(':memory:'); db.close();"
  log_ok "better-sqlite3 rebuilt and verified"
fi

# ------------------------------------------------------------------------------
# 3. Verify ESM TypeScript backend bootstrap, SQLite schema, 20 presets & codegen
# ------------------------------------------------------------------------------
log_info "Verifying SQLite schema, 20-preset seed & codegen engine..."
"$ROOT_DIR/node_modules/.bin/tsx" -e "
  import { seedDatabaseIfEmpty } from './server/db/seed';
  import { db } from './server/db/index';
  import { projects, projectGraphs } from './server/db/schema';
  import { generateAllCode } from './server/toolchain/codeGenerator';
  (async () => {
    await seedDatabaseIfEmpty();
    const all = db.select().from(projects).all();
    const first = all[0];
    const g = db.select().from(projectGraphs).all()[0];
    const nodes = g ? JSON.parse(g.nodesJson) : [];
    const edges = g ? JSON.parse(g.edgesJson) : [];
    const bundle = generateAllCode(first, nodes, edges, []);
    if (!bundle.vivadoTcl || !bundle.cCode) throw new Error('Empty codegen output');
    console.log('DB OK: projects=' + all.length + ' codegen=' + bundle.cFilename);
  })();
" 2>&1 | tee -a "$INSTALL_LOG"
log_ok "SQLite DB (data/zynqflow.db), 20 presets & codegen engine verified"

# ------------------------------------------------------------------------------
# 4. Dynamically discover existing Xilinx Vivado, Vitis, Vivado_Lab, hw_server
#    (Discovery only — never downloads or installs Xilinx tools)
# ------------------------------------------------------------------------------
log_info "Scanning host machine for existing Xilinx Vivado & Vitis (discovery only)..."

SEARCH_ROOTS=(
  "/tools/Xilinx"
  "/tools/xilinx"
  "/opt/Xilinx"
  "/opt/xilinx"
  "/tools/AMD"
  "/opt/AMD"
  "/opt/amd"
  "/usr/local/Xilinx"
  "/usr/local/xilinx"
  "/data/Xilinx"
  "$HOME/Xilinx"
  "$HOME/AMD"
)

for env_dir in "${XILINX_VIVADO:-}" "${XILINX_VITIS:-}" "${XILINX_SDK:-}" "${XILINX_HLS:-}"; do
  if [ -n "$env_dir" ] && [ -d "$env_dir" ]; then
    SEARCH_ROOTS=("$(dirname "$(dirname "$env_dir")")" "$(dirname "$env_dir")" "${SEARCH_ROOTS[@]}")
  fi
done

discover_xilinx_tool() {
  local bin_name="$1"
  local reject_vivado_for_xsct="$2"
  shift 2
  local products=("$@")

  if command -v "$bin_name" >/dev/null 2>&1; then
    local p
    p="$(command -v "$bin_name")"
    if [ "$reject_vivado_for_xsct" = "1" ] && [[ "$p" == *"/Vivado/"* ]]; then
      log_warn "Ignoring PATH xsct inside Vivado ($p) for Vitis SDK; scanning Vitis/SDK installs..."
    else
      echo "$p"
      return 0
    fi
  fi

  local candidates=()
  for root in "${SEARCH_ROOTS[@]}"; do
    [ -d "$root" ] || continue
    for prod in "${products[@]}"; do
      if [ -d "$root/$prod" ]; then
        while IFS= read -r hit; do
          [ -x "$hit" ] && candidates+=("$hit")
        done < <(find "$root/$prod" -maxdepth 3 -type f -name "$bin_name" -path "*/bin/*" 2>/dev/null || true)
      fi
      while IFS= read -r hit; do
        [ -x "$hit" ] && candidates+=("$hit")
      done < <(find "$root" -maxdepth 4 -type f -name "$bin_name" -path "*/$prod/bin/*" 2>/dev/null || true)
    done
  done

  if [ "${#candidates[@]}" -gt 0 ]; then
    printf '%s\n' "${candidates[@]}" | sort -Vr | head -n 1
    return 0
  fi

  return 1
}

discover_arm_gcc() {
  if command -v arm-none-eabi-gcc >/dev/null 2>&1; then
    command -v arm-none-eabi-gcc
    return 0
  fi
  for root in "${SEARCH_ROOTS[@]}"; do
    [ -d "$root" ] || continue
    local hit
    hit="$(find "$root" -maxdepth 8 -type f -name "arm-none-eabi-gcc" -path "*/bin/arm-none-eabi-gcc" 2>/dev/null | sort -Vr | head -n 1 || true)"
    if [ -n "$hit" ] && [ -x "$hit" ]; then
      echo "$hit"
      return 0
    fi
  done
  return 1
}

VIVADO_PATH="$(discover_xilinx_tool "vivado" "0" "Vivado" || true)"
XSCT_PATH="$(discover_xilinx_tool "xsct" "1" "Vitis" "SDK" || true)"
VITIS_PATH="$(discover_xilinx_tool "vitis" "0" "Vitis" || true)"
HW_SERVER_PATH="$(discover_xilinx_tool "hw_server" "0" "Vivado" "Vitis" "Vivado_Lab" "SDK" || true)"
BOOTGEN_PATH="$(discover_xilinx_tool "bootgen" "0" "Vitis" "Vivado" "SDK" || true)"
ARM_GCC_PATH="$(discover_arm_gcc || true)"
SSH_PATH="$(command -v ssh || true)"

report_tool() {
  local label="$1"
  local val="$2"
  if [ -n "$val" ]; then
    log_ok "$(printf '%-18s %s' "$label" "$val")"
  else
    log_warn "$(printf '%-18s Not found (Mock Runner still works)' "$label")"
  fi
}

echo ""
log_info "Toolchain Discovery Summary:"
report_tool "vivado:"            "$VIVADO_PATH"
report_tool "xsct (Vitis):"      "$XSCT_PATH"
report_tool "vitis:"             "$VITIS_PATH"
report_tool "hw_server:"         "$HW_SERVER_PATH"
report_tool "bootgen:"           "$BOOTGEN_PATH"
report_tool "arm-none-eabi-gcc:" "$ARM_GCC_PATH"
report_tool "ssh:"               "$SSH_PATH"
echo ""

# ------------------------------------------------------------------------------
# 5. Live Execution Sanity Checks & OS Prerequisites (Vivado, XSCT, udev, libs)
# ------------------------------------------------------------------------------
VIVADO_EXEC_OK="false"
XSCT_EXEC_OK="false"
WARNINGS=()

if [ -n "$VIVADO_PATH" ]; then
  log_info "Verifying Vivado CLI execution ($VIVADO_PATH -version)..."
  set +e
  VIVADO_OUT="$(run_with_timeout 15 "$VIVADO_PATH" -version 2>&1)"
  VIV_RC=$?
  set -e
  VIVADO_BANNER="$(printf '%s\n' "$VIVADO_OUT" | head -n 3)"
  if [ "$VIV_RC" -eq 0 ] && [ -n "$VIVADO_BANNER" ]; then
    VIVADO_EXEC_OK="true"
    log_ok "Vivado verified: $(echo "$VIVADO_BANNER" | tr '\n' ' ')"
  else
    log_warn "Vivado binary exists ($VIVADO_PATH), but test launch returned code $VIV_RC."
    WARNINGS+=("Vivado failed -version check (rc=$VIV_RC). On Ubuntu/Debian install: sudo apt install libtinfo5 libncurses5 libxrender1 libxtst6 libxi6")
  fi
fi

if [ -n "$XSCT_PATH" ]; then
  log_info "Verifying Vitis XSCT execution ($XSCT_PATH)..."
  TMP_XSCT_TCL="$ROOT_DIR/data/logs/_verify_xsct.tcl"
  printf 'puts "XSCT_VERIFY_OK"\nexit\n' > "$TMP_XSCT_TCL"
  set +e
  XSCT_OUT="$(run_with_timeout 20 "$XSCT_PATH" "$TMP_XSCT_TCL" 2>&1)"
  XSCT_RC=$?
  set -e
  rm -f "$TMP_XSCT_TCL"
  if [ "$XSCT_RC" -eq 0 ] && echo "$XSCT_OUT" | grep -q "XSCT_VERIFY_OK"; then
    XSCT_EXEC_OK="true"
    log_ok "Vitis XSCT verified cleanly"
  else
    log_warn "XSCT binary exists ($XSCT_PATH), but probe returned rc=$XSCT_RC."
    WARNINGS+=("XSCT failed script probe (rc=$XSCT_RC). Output: $(echo "$XSCT_OUT" | tail -n 2 | tr '\n' ' ')")
  fi
fi

if [ -n "$VIVADO_PATH" ] && [ -n "$XSCT_PATH" ]; then
  VIV_VER="$(echo "$VIVADO_PATH" | grep -oE '20[0-9]{2}\.[0-9]+' | head -n 1 || true)"
  XSCT_VER="$(echo "$XSCT_PATH" | grep -oE '20[0-9]{2}\.[0-9]+' | head -n 1 || true)"
  if [ -n "$VIV_VER" ] && [ -n "$XSCT_VER" ] && [ "$VIV_VER" != "$XSCT_VER" ]; then
    MSG="Version mismatch: Vivado ($VIV_VER) vs Vitis XSCT ($XSCT_VER). Align versions to avoid XSA errors."
    log_warn "$MSG"
    WARNINGS+=("$MSG")
  fi
fi

if [ -n "$VIVADO_PATH" ] && [ -z "$XSCT_PATH" ] && [ -n "$VITIS_PATH" ]; then
  MSG="Vitis detected ($VITIS_PATH) without classic xsct (Vitis 2025.1+ removed xsct). Use Vitis 2022.1-2024.2 for automated FreeRTOS BSP builds."
  log_warn "$MSG"
  WARNINGS+=("$MSG")
fi

if [[ "$ROOT_DIR" =~ [[:space:]] ]]; then
  MSG="Install directory '$ROOT_DIR' contains spaces; set ARTIFACTS_DIR=/tmp/zynq_ws in .env so Vitis GNU Make will not fail."
  log_warn "$MSG"
  WARNINGS+=("$MSG")
fi

if [ "$(uname -s)" = "Linux" ]; then
  if [ -n "$VIVADO_PATH" ] || [ -n "$HW_SERVER_PATH" ]; then
    if ! ls /etc/udev/rules.d/*xilinx* /etc/udev/rules.d/*digilent* >/dev/null 2>&1; then
      MSG="No Xilinx/Digilent USB JTAG udev rules found in /etc/udev/rules.d. Run cable driver install script before JTAG flashing without sudo."
      log_warn "$MSG"
      WARNINGS+=("$MSG")
    else
      log_ok "Linux USB JTAG udev rules detected"
    fi
  fi
  if grep -qi microsoft /proc/version 2>/dev/null && [ -z "$VIVADO_PATH" ]; then
    if ls /mnt/*/Xilinx/Vivado/*/bin/vivado.bat >/dev/null 2>&1 || ls /mnt/*/AMD/*/Vivado/bin/vivado.bat >/dev/null 2>&1; then
      MSG="WSL2 detected with Windows Vivado (.bat) on /mnt/*. For Real CLI + Windows USB JTAG/UART, run 'npm run setup:win' natively in Windows PowerShell."
      log_warn "$MSG"
      WARNINGS+=("$MSG")
    fi
  fi
fi

# ------------------------------------------------------------------------------
# 6. Update .env safely (preserving user keys & clearing stale missing paths)
# ------------------------------------------------------------------------------
ENV_FILE="$ROOT_DIR/.env"
if [ ! -f "$ENV_FILE" ]; then
  cp "$ROOT_DIR/.env.example" "$ENV_FILE"
fi

sync_env_tool() {
  local key="$1"
  local val="$2"
  node -e '
    const fs = require("fs");
    const file = process.argv[1], key = process.argv[2], val = process.argv[3];
    let txt = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const activeRe = new RegExp("^" + key + "=(.*)$", "m");
    const anyRe = new RegExp("^#?\\s*" + key + "=.*$", "m");
    if (val) {
      const line = key + "=\"" + val.replace(/"/g, "\\\"") + "\"";
      txt = anyRe.test(txt) ? txt.replace(anyRe, line) : (txt.trimEnd() + "\n" + line + "\n");
    } else {
      const m = txt.match(activeRe);
      if (m) {
        const prev = m[1].replace(/^["'\'']|["'\'']$/g, "");
        if (prev && !fs.existsSync(prev)) {
          txt = txt.replace(activeRe, "# " + key + "=\"" + prev + "\" # cleared missing path");
        }
      }
    }
    fs.writeFileSync(file, txt, "utf8");
  ' "$ENV_FILE" "$key" "$val"
}

sync_env_tool "VIVADO_BIN"    "$VIVADO_PATH"
sync_env_tool "XSCT_BIN"      "$XSCT_PATH"
sync_env_tool "VITIS_BIN"     "$VITIS_PATH"
sync_env_tool "HW_SERVER_BIN" "$HW_SERVER_PATH"
sync_env_tool "BOOTGEN_BIN"   "$BOOTGEN_PATH"
sync_env_tool "ARM_GCC_BIN"   "$ARM_GCC_PATH"
sync_env_tool "SSH_BIN"       "$SSH_PATH"
log_ok "Synchronized .env toolchain configuration"

# Write structured install verification report for /api/diagnostics
node -e '
  const fs = require("fs");
  const report = {
    installedAt: new Date().toISOString(),
    platform: process.platform + "-" + process.arch,
    nodeVersion: process.version,
    rootDir: process.argv[1],
    vivadoPath: process.argv[2] || null,
    vivadoExecOk: process.argv[3] === "true",
    xsctPath: process.argv[4] || null,
    xsctExecOk: process.argv[5] === "true",
    vitisPath: process.argv[6] || null,
    hwServerPath: process.argv[7] || null,
    bootgenPath: process.argv[8] || null,
    armGccPath: process.argv[9] || null,
    warnings: process.argv.slice(10).filter(Boolean),
  };
  fs.writeFileSync(process.argv[1] + "/data/logs/install-verify.json", JSON.stringify(report, null, 2));
' "$ROOT_DIR" "$VIVADO_PATH" "$VIVADO_EXEC_OK" "$XSCT_PATH" "$XSCT_EXEC_OK" "$VITIS_PATH" "$HW_SERVER_PATH" "$BOOTGEN_PATH" "$ARM_GCC_PATH" ${WARNINGS[@]+"${WARNINGS[@]}"}
log_ok "Saved install diagnostics report ($VERIFY_JSON)"

# ------------------------------------------------------------------------------
# 7. Verify TypeScript typecheck & Vite production bundle
# ------------------------------------------------------------------------------
log_info "Verifying TypeScript types (npm run lint)..."
npm run lint 2>&1 | tee -a "$INSTALL_LOG"
log_ok "TypeScript check passed"

log_info "Verifying production frontend bundle (npm run build)..."
npm run build 2>&1 | tee -a "$INSTALL_LOG"
log_ok "Vite build succeeded (dist/)"

log_ok "Setup complete! Install log saved at $INSTALL_LOG"
echo ""
echo -e "${GREEN}${BOLD}Setup complete!${NC}"
echo "  Start development server : npm run dev"
echo "  Start production server  : npm run start"
echo "  Open IDE in browser      : http://localhost:3000"
echo "  Install trace log        : $INSTALL_LOG"
echo "  Verify report JSON       : $VERIFY_JSON"
if [ -n "$VIVADO_PATH" ] && [ -n "$XSCT_PATH" ]; then
  echo -e "  ${GREEN}Real CLI Ready:${NC} Switch 'Vivado / Vitis Execution Mode' to 'Real Local CLI' in Target & Flash Settings."
else
  echo -e "  ${YELLOW}Note:${NC} Vivado/Vitis XSCT were not both detected. Mock Runner works immediately; for Real CLI set VIVADO_BIN & XSCT_BIN in .env."
fi
