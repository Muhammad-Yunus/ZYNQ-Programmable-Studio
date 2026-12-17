#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# ZYNQ Programmable Studio — Full Local Installer & Xilinx Vivado/Vitis Auto-Discovery
# Supports: Ubuntu / Debian / Arch / Fedora / macOS / WSL2
# ==============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

mkdir -p data data/artifacts data/logs
INSTALL_LOG="$ROOT_DIR/data/logs/install.log"
: > "$INSTALL_LOG"

BLUE='\033[0;34m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BOLD='\033[1m'
NC='\033[0m'

log_write() { printf '[%s] [%s] %s\n' "$(date -u +%H:%M:%S)" "$1" "$2" >> "$INSTALL_LOG"; }
log_info()  { echo -e "${BLUE}[INFO]${NC}  $*"; log_write "INFO" "$*"; }
log_ok()    { echo -e "${GREEN}[OK]${NC}    $*"; log_write "OK" "$*"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC}  $*"; log_write "WARN" "$*"; }
log_err()   { echo -e "${RED}[ERR]${NC}   $*"; log_write "ERR" "$*"; }

echo -e "${BOLD}==============================================================${NC}"
echo -e "${BOLD}  ZYNQ Programmable Studio — Full Dependency & Toolchain Setup${NC}"
echo -e "${BOLD}==============================================================${NC}"
log_write "INFO" "Platform: $(uname -a)"

# ------------------------------------------------------------------------------
# 1. Check & verify Node.js >= 20, npm, and optional native C++ build toolchain
# ------------------------------------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  log_err "Node.js is not installed. Please install Node.js v20+ LTS (https://nodejs.org/) and re-run."
  exit 1
fi

NODE_VER_RAW="$(node -v | sed 's/^v//')"
NODE_MAJOR="${NODE_VER_RAW%%.*}"
if [ "$NODE_MAJOR" -lt 20 ]; then
  log_err "Node.js v$NODE_VER_RAW detected, but v20+ is required."
  exit 1
fi
log_ok "Node.js v$NODE_VER_RAW detected"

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
  log_warn "Optional native build tools missing (${MISSING_SYS_TOOLS[*]}). Prebuilt better-sqlite3 will be used if available."
fi

# ------------------------------------------------------------------------------
# 2. Install all Node.js dependencies & verify tsx, vite, and better-sqlite3
# ------------------------------------------------------------------------------
log_info "Installing all npm dependencies..."
npm install --no-audit --no-fund

if [ ! -x "$ROOT_DIR/node_modules/.bin/tsx" ]; then
  log_err "Expected runtime runner node_modules/.bin/tsx is missing after npm install."
  exit 1
fi
if [ ! -x "$ROOT_DIR/node_modules/.bin/vite" ]; then
  log_err "Expected frontend bundler node_modules/.bin/vite is missing after npm install."
  exit 1
fi
log_ok "Core Node runners (tsx, vite) verified"

if node -e "const DB = require('better-sqlite3'); const db = new DB(':memory:'); db.close();" >/dev/null 2>&1; then
  log_ok "Native better-sqlite3 SQLite module verified"
else
  log_warn "better-sqlite3 failed to load; rebuilding native bindings..."
  npm rebuild better-sqlite3
  node -e "const DB = require('better-sqlite3'); const db = new DB(':memory:'); db.close();"
  log_ok "better-sqlite3 rebuilt and verified"
fi

# ------------------------------------------------------------------------------
# 3. Verify ESM TypeScript backend bootstrap & SQLite schema
# ------------------------------------------------------------------------------
log_info "Verifying ESM backend DB bootstrap (data/zynqflow.db)..."
npx tsx -e "import './server/db/index.ts';"
log_ok "Database directory and schema ready (data/zynqflow.db)"

# ------------------------------------------------------------------------------
# 4. Dynamically discover existing Xilinx Vivado, Vitis, Vivado_Lab, hw_server
#    (Discovery only — never downloads or installs Xilinx tools)
# ------------------------------------------------------------------------------
log_info "Dynamically scanning host machine for existing Xilinx Vivado & Vitis (discovery only)..."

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

# Inspect active Xilinx env variables if user already sourced settings64.sh
for env_dir in "${XILINX_VIVADO:-}" "${XILINX_VITIS:-}" "${XILINX_SDK:-}" "${XILINX_HLS:-}"; do
  if [ -n "$env_dir" ] && [ -d "$env_dir" ]; then
    SEARCH_ROOTS=("$(dirname "$(dirname "$env_dir")")" "$(dirname "$env_dir")" "${SEARCH_ROOTS[@]}")
  fi
done

discover_xilinx_tool() {
  local bin_name="$1"
  shift
  local products=("$@")

  # 1. Active PATH first
  if command -v "$bin_name" >/dev/null 2>&1; then
    command -v "$bin_name"
    return 0
  fi

  # 2. Classic (<root>/<Product>/<ver>/bin) & Unified (<root>/<ver>/<Product>/bin)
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

VIVADO_PATH="$(discover_xilinx_tool "vivado" "Vivado" || true)"
XSCT_PATH="$(discover_xilinx_tool "xsct" "Vitis" "Vivado" "SDK" || true)"
VITIS_PATH="$(discover_xilinx_tool "vitis" "Vitis" || true)"
HW_SERVER_PATH="$(discover_xilinx_tool "hw_server" "Vivado" "Vitis" "Vivado_Lab" "SDK" || true)"
BOOTGEN_PATH="$(discover_xilinx_tool "bootgen" "Vitis" "Vivado" "SDK" || true)"
ARM_GCC_PATH="$(discover_arm_gcc || true)"
SSH_PATH="$(command -v ssh || true)"

report_tool() {
  local label="$1"
  local val="$2"
  if [ -n "$val" ]; then
    log_ok "$(printf '%-18s %s' "$label" "$val")"
  else
    log_warn "$(printf '%-18s Not found (Mock Runner will still work)' "$label")"
  fi
}

echo ""
log_info "Toolchain Discovery Summary:"
report_tool "vivado:"            "$VIVADO_PATH"
report_tool "xsct:"              "$XSCT_PATH"
report_tool "vitis:"             "$VITIS_PATH"
report_tool "hw_server:"         "$HW_SERVER_PATH"
report_tool "bootgen:"           "$BOOTGEN_PATH"
report_tool "arm-none-eabi-gcc:" "$ARM_GCC_PATH"
report_tool "ssh:"               "$SSH_PATH"
echo ""

# WSL2 check: warn if user only has Windows Vivado.bat under /mnt/*
if grep -qi microsoft /proc/version 2>/dev/null && [ -z "$VIVADO_PATH" ]; then
  if ls /mnt/*/Xilinx/Vivado/*/bin/vivado.bat >/dev/null 2>&1 || ls /mnt/*/AMD/*/Vivado/bin/vivado.bat >/dev/null 2>&1; then
    log_warn "WSL2 detected with Windows Vivado (.bat) on /mnt/*. For Real CLI + Windows USB JTAG/UART, run 'npm run setup:win' natively in Windows PowerShell."
  fi
fi

# ------------------------------------------------------------------------------
# 5. Update .env safely (preserving existing GEMINI_API_KEY / APP_URL)
# ------------------------------------------------------------------------------
ENV_FILE="$ROOT_DIR/.env"
if [ ! -f "$ENV_FILE" ]; then
  cp "$ROOT_DIR/.env.example" "$ENV_FILE"
fi

upsert_env() {
  local key="$1"
  local val="$2"
  [ -n "$val" ] || return 0
  node -e '
    const fs = require("fs");
    const file = process.argv[1], key = process.argv[2], val = process.argv[3];
    let txt = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const re = new RegExp("^#?\\s*" + key + "=.*$", "m");
    const line = key + "=\"" + val.replace(/"/g, "\\\"") + "\"";
    txt = re.test(txt) ? txt.replace(re, line) : (txt.trimEnd() + "\n" + line + "\n");
    fs.writeFileSync(file, txt, "utf8");
  ' "$ENV_FILE" "$key" "$val"
}

upsert_env "VIVADO_BIN"    "$VIVADO_PATH"
upsert_env "XSCT_BIN"      "$XSCT_PATH"
upsert_env "VITIS_BIN"     "$VITIS_PATH"
upsert_env "HW_SERVER_BIN" "$HW_SERVER_PATH"
upsert_env "BOOTGEN_BIN"   "$BOOTGEN_PATH"
upsert_env "ARM_GCC_BIN"   "$ARM_GCC_PATH"
upsert_env "SSH_BIN"       "$SSH_PATH"
log_ok "Saved discovered toolchain paths into .env"

# ------------------------------------------------------------------------------
# 6. Verify TypeScript typecheck & Vite production bundle
# ------------------------------------------------------------------------------
log_info "Verifying TypeScript types (npm run lint)..."
npm run lint
log_ok "TypeScript check passed"

log_info "Verifying production frontend bundle (npm run build)..."
npm run build
log_ok "Vite build succeeded (dist/)"

log_ok "Setup complete! Install log saved at $INSTALL_LOG"
echo ""
echo -e "${GREEN}${BOLD}Setup complete!${NC}"
echo "  Start development server : npm run dev"
echo "  Start production server  : npm run start"
echo "  Open IDE in browser      : http://localhost:3000"
echo "  Install trace log        : $INSTALL_LOG"
if [ -n "$VIVADO_PATH" ] && [ -n "$XSCT_PATH" ]; then
  echo -e "  ${GREEN}Real CLI Ready:${NC} Switch 'Vivado / Vitis Execution Mode' to 'Real Local CLI' in Target & Flash Settings."
else
  echo -e "  ${YELLOW}Note:${NC} Vivado/XSCT were not detected automatically. If installed in a custom path,"
  echo "        set VIVADO_BIN and XSCT_BIN in .env or source <Xilinx>/Vivado/<ver>/settings64.sh before 'npm run dev'."
fi
