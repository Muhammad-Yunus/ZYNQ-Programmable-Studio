#!/usr/bin/env bash
set -Eeuo pipefail

# ==============================================================================
# ZYNQ Programmable Studio — Interactive Linux / macOS / WSL2 Installer
# Step-by-step checks, dependency confirmation, AMDDesignTools 2025.x & classic
# Xilinx Vivado/Vitis discovery (strictly rejects non-Xilinx toolchains),
# interactive missing-path prompts, live CLI probes, .env sync, lint & build.
# ==============================================================================

AUTO_ACCEPT=0
NON_INTERACTIVE=0
for arg in "$@"; do
  case "$arg" in
    -y|--yes) AUTO_ACCEPT=1 ;;
    --non-interactive) NON_INTERACTIVE=1; AUTO_ACCEPT=1 ;;
    -h|--help)
      cat <<'EOF'
Usage: bash scripts/install.sh [OPTIONS]

Options:
  -y, --yes            Auto-accept confirmation prompts (still prompts for missing Xilinx paths if TTY)
  --non-interactive    Skip all interactive prompts (CI/automation mode)
  -h, --help           Show this help message
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $arg (use --help)" >&2
      exit 1
      ;;
  esac
done

CAN_PROMPT_INPUT=0
if [ "$NON_INTERACTIVE" -eq 0 ] && [ -t 0 ]; then
  CAN_PROMPT_INPUT=1
fi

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
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

log_write() { printf '[%s] [%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" >> "$INSTALL_LOG"; }
log_info()  { echo -e "${BLUE}[INFO]${NC}  $*"; log_write "INFO" "$*"; }
log_ok()    { echo -e "${GREEN}[OK]${NC}    $*"; log_write "OK" "$*"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC}  $*"; log_write "WARN" "$*"; }
log_err()   { echo -e "${RED}[ERR]${NC}   $*"; log_write "ERR" "$*"; }
log_step()  {
  echo ""
  echo -e "${CYAN}${BOLD}--- [Step $1/$2] $3 ---${NC}"
  log_write "STEP" "[$1/$2] $3"
}

on_err() {
  local line_no="$1"
  local cmd="$2"
  log_err "Installer aborted at line $line_no while executing: $cmd"
  echo -e "${RED}See full trace log at: $INSTALL_LOG${NC}"
}
trap 'on_err "$LINENO" "$BASH_COMMAND"' ERR

confirm_step() {
  local prompt="$1"
  local default_yes="${2:-1}"
  if [ "$AUTO_ACCEPT" -eq 1 ]; then
    log_write "INFO" "Auto-confirmed: $prompt -> Yes"
    return 0
  fi
  if [ ! -t 0 ]; then
    [ "$default_yes" -eq 1 ] && return 0 || return 1
  fi
  local hint="[Y/n]"
  [ "$default_yes" -eq 0 ] && hint="[y/N]"
  local ans
  while true; do
    read -r -p "$prompt $hint: " ans || ans=""
    ans="$(echo "$ans" | tr '[:upper:]' '[:lower:]' | xargs)"
    if [ -z "$ans" ]; then
      [ "$default_yes" -eq 1 ] && return 0 || return 1
    fi
    case "$ans" in
      y|yes) return 0 ;;
      n|no)  return 1 ;;
      *) echo -e "  ${YELLOW}Please enter 'y' or 'n'.${NC}" ;;
    esac
  done
}

read_optional_path() {
  local prompt="$1"
  local raw=""
  read -r -p "$prompt: " raw || raw=""
  # Strip surrounding quotes and whitespace
  raw="${raw#"${raw%%[![:space:]]*}"}"
  raw="${raw%"${raw##*[![:space:]]}"}"
  raw="${raw#\"}"; raw="${raw%\"}"
  raw="${raw#\'}"; raw="${raw%\'}"
  if [ "${#raw}" -gt 1 ]; then
    raw="${raw%/}"
  fi
  # Expand leading ~/
  if [[ "$raw" == "~/"* ]]; then
    raw="$HOME/${raw#~/}"
  elif [ "$raw" = "~" ]; then
    raw="$HOME"
  fi
  printf '%s' "$raw"
}

normalize_xilinx_root() {
  local p="$1"
  [ -z "$p" ] && return 0
  if [ -f "$p" ]; then
    p="$(dirname "$p")"
  fi
  if [[ "$p" == */bin ]]; then
    p="$(dirname "$p")"
  fi
  case "$p" in
    */Vivado|*/Vitis|*/Vivado_Lab|*/SDK) p="$(dirname "$p")" ;;
  esac
  printf '%s' "$p"
}

run_with_timeout() {
  local secs="$1"
  shift
  if command -v timeout >/dev/null 2>&1; then
    timeout "${secs}s" "$@"
  else
    "$@"
  fi
}

echo -e "${YELLOW}${BOLD}==================================================================${NC}"
echo -e "${YELLOW}${BOLD}  ZYNQ Programmable Studio — Interactive Setup & Toolchain Verify${NC}"
echo -e "${YELLOW}${BOLD}==================================================================${NC}"
log_write "INFO" "Host: $(uname -a)"
log_write "INFO" "RootDir: $ROOT_DIR"
if [ "$NON_INTERACTIVE" -eq 1 ]; then
  log_info "Running in non-interactive mode (--non-interactive)."
fi

# ==============================================================================
# Step 1/7: System Prerequisites
# ==============================================================================
log_step 1 7 "Checking system prerequisites"

if ! command -v node >/dev/null 2>&1; then
  log_err "Node.js is not installed. Install Node.js v20+ LTS (https://nodejs.org/) and re-run."
  echo "  Ubuntu/Debian: curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs"
  echo "  macOS:         brew install node@20"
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

if command -v git >/dev/null 2>&1; then
  log_ok "Git detected ($(command -v git))"
else
  log_warn "Git not found (optional, recommended for updates)."
fi

SYSTEM_PYTHON=""
SKIPPED_VENV_PYTHON=""
while IFS= read -r py_cand; do
  [ -n "$py_cand" ] && [ -x "$py_cand" ] || continue
  py_root="$(dirname "$(dirname "$py_cand")")"
  if [[ "$py_cand" == */venv/* || "$py_cand" == */.venv/* || "$py_cand" == */virtualenv/* || "$py_cand" == */conda/* || "$py_cand" == */envs/* || "$py_cand" == */.ecs-toolchain/* || -f "$py_root/pyvenv.cfg" ]]; then
    [ -z "$SKIPPED_VENV_PYTHON" ] && SKIPPED_VENV_PYTHON="$py_cand"
    continue
  fi
  SYSTEM_PYTHON="$py_cand"
  break
done < <(which -a python3 2>/dev/null || true)

MISSING_SYS_TOOLS=()
[ -n "$SYSTEM_PYTHON" ] || MISSING_SYS_TOOLS+=("python3")
command -v make >/dev/null 2>&1 || MISSING_SYS_TOOLS+=("make")
if ! command -v g++ >/dev/null 2>&1 && ! command -v clang++ >/dev/null 2>&1; then
  MISSING_SYS_TOOLS+=("g++")
fi
if [ -n "$SKIPPED_VENV_PYTHON" ] && [ -z "$SYSTEM_PYTHON" ]; then
  log_info "Skipping virtualenv/external Python ($SKIPPED_VENV_PYTHON) so it stays untouched."
fi
if [ "${#MISSING_SYS_TOOLS[@]}" -gt 0 ]; then
  log_warn "Optional native C++ tools missing (${MISSING_SYS_TOOLS[*]}). Prebuilt better-sqlite3 will be used if available (setup never modifies any Python venv)."
  if [ "$(uname -s)" = "Darwin" ]; then
    echo "  macOS hint:         xcode-select --install"
  elif command -v apt >/dev/null 2>&1; then
    echo "  Ubuntu/Debian hint: sudo apt update && sudo apt install -y build-essential python3"
  elif command -v dnf >/dev/null 2>&1; then
    echo "  Fedora/RHEL hint:   sudo dnf install -y gcc-c++ make python3"
  elif command -v pacman >/dev/null 2>&1; then
    echo "  Arch hint:          sudo pacman -S --needed base-devel python"
  fi
else
  log_ok "Native C++ build tools (system python3, make, compiler) detected"
fi

if command -v df >/dev/null 2>&1; then
  FREE_KB="$(df -Pk "$ROOT_DIR" | awk 'NR==2 {print $4}' || echo 0)"
  if [ "${FREE_KB:-0}" -gt 0 ]; then
    FREE_GB="$(awk -v k="$FREE_KB" 'BEGIN {printf "%.1f", k/1024/1024}')"
    if [ "$FREE_KB" -lt 1048576 ]; then
      log_warn "Low free disk space at $ROOT_DIR (${FREE_GB} GB free)."
    else
      log_ok "Disk space available: ${FREE_GB} GB free"
    fi
  fi
fi

# ==============================================================================
# Step 2/7: Node.js Dependencies & Native better-sqlite3
# ==============================================================================
log_step 2 7 "Checking & installing Node.js dependencies"

REQ_CHECK_JS='
  const required = [
    "express","dotenv","drizzle-orm","better-sqlite3","@google/genai",
    "react","react-dom","react-router-dom","@fluentui/react-components",
    "lucide-react","vite","tsx"
  ];
  const missing = required.filter(p => { try { require.resolve(p); return false; } catch { return true; } });
  if (missing.length > 0) { console.error("Missing npm packages:", missing.join(", ")); process.exit(1); }
'

DEPS_READY=0
if [ -x "$ROOT_DIR/node_modules/.bin/tsx" ] && [ -x "$ROOT_DIR/node_modules/.bin/vite" ]; then
  if node -e "$REQ_CHECK_JS" >/dev/null 2>&1; then
    DEPS_READY=1
  fi
fi

SHOULD_INSTALL=0
if [ "$DEPS_READY" -eq 1 ]; then
  log_ok "All core npm packages are already installed."
  if [ "$AUTO_ACCEPT" -eq 0 ] && [ -t 0 ]; then
    if confirm_step "Re-sync npm packages now (optional)?" 0; then
      SHOULD_INSTALL=1
    fi
  fi
else
  log_warn "One or more required npm dependencies are missing."
  if ! confirm_step "Install missing Node.js dependencies with npm install now?" 1; then
    log_err "Cannot continue without required npm dependencies."
    exit 1
  fi
  SHOULD_INSTALL=1
fi

if [ "$SHOULD_INSTALL" -eq 1 ]; then
  log_info "Running npm install --no-audit --no-fund..."
  if ! npm install --no-audit --no-fund >> "$INSTALL_LOG" 2>&1; then
    log_warn "Standard npm install failed; retrying with --legacy-peer-deps..."
    if ! npm install --no-audit --no-fund --legacy-peer-deps >> "$INSTALL_LOG" 2>&1; then
      log_warn "Retry with --legacy-peer-deps failed; retrying with --prefer-online --legacy-peer-deps..."
      npm install --no-audit --no-fund --prefer-online --legacy-peer-deps 2>&1 | tee -a "$INSTALL_LOG"
    fi
  fi
fi

if [ ! -x "$ROOT_DIR/node_modules/.bin/tsx" ]; then
  log_err "Expected runtime runner node_modules/.bin/tsx is missing."
  exit 1
fi
if [ ! -x "$ROOT_DIR/node_modules/.bin/vite" ]; then
  log_err "Expected frontend bundler node_modules/.bin/vite is missing."
  exit 1
fi
node -e "$REQ_CHECK_JS"
log_ok "All core runtime & frontend packages verified"

if node -e "const DB = require('better-sqlite3'); const db = new DB(':memory:'); db.close();" >/dev/null 2>&1; then
  log_ok "Native better-sqlite3 SQLite module verified"
else
  log_warn "better-sqlite3 prebuilt binary failed to load."
  if ! confirm_step "Rebuild native better-sqlite3 C++ binding now?" 1; then
    log_err "better-sqlite3 is required for the local SQLite database."
    exit 1
  fi
  if ! npm rebuild better-sqlite3 2>&1 | tee -a "$INSTALL_LOG"; then
    log_err "better-sqlite3 native rebuild failed. Install build tools and re-run."
    exit 1
  fi
  node -e "const DB = require('better-sqlite3'); const db = new DB(':memory:'); db.close();"
  log_ok "better-sqlite3 rebuilt and verified"
fi

# ==============================================================================
# Step 3/7: SQLite Schema, 20 Presets & Codegen Engine
# ==============================================================================
log_step 3 7 "Verifying SQLite database, presets & codegen engine"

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

# ==============================================================================
# Step 4/7: Discover AMD/Xilinx Vivado, Vitis, AMDDesignTools & ARM GCC
#           (Strictly Xilinx-only — ignores STM32CubeIDE, system gcc, etc.)
# ==============================================================================
log_step 4 7 "Detecting AMD/Xilinx Vivado, Vitis, hw_server, bootgen & ARM GCC"

SEARCH_ROOTS=(
  "/tools/Xilinx"
  "/tools/xilinx"
  "/tools/AMD"
  "/tools/AMDDesignTools"
  "/opt/Xilinx"
  "/opt/xilinx"
  "/opt/AMD"
  "/opt/amd"
  "/opt/AMDDesignTools"
  "/usr/local/Xilinx"
  "/usr/local/xilinx"
  "/data/Xilinx"
  "/data/AMDDesignTools"
  "$HOME/Xilinx"
  "$HOME/AMD"
  "$HOME/AMDDesignTools"
)

for env_dir in "${XILINX_VIVADO:-}" "${XILINX_VITIS:-}" "${XILINX_SDK:-}" "${XILINX_HLS:-}"; do
  if [ -n "$env_dir" ] && [ -d "$env_dir" ]; then
    SEARCH_ROOTS=("$env_dir" "$(dirname "$env_dir")" "$(dirname "$(dirname "$env_dir")")" "${SEARCH_ROOTS[@]}")
  fi
done

is_xilinx_tool_path() {
  case "$1" in
    */Xilinx/*|*/xilinx/*|*/AMD/*|*/amd/*|*/AMDDesignTools/*|*/amddesigntools/*|*/Vivado/*|*/Vivado_Lab/*|*/Vitis/*|*/SDK/*) return 0 ;;
    *) return 1 ;;
  esac
}

is_xilinx_arm_gcc_path() {
  case "$1" in
    */Vitis/*gnu/aarch32/*|*/SDK/*gnu/aarch32/*) return 0 ;;
    */Xilinx/*/Vitis/*|*/Xilinx/*/SDK/*|*/xilinx/*/Vitis/*|*/xilinx/*/SDK/*) return 0 ;;
    */AMD/*/Vitis/*|*/AMD/*/SDK/*|*/amd/*/Vitis/*|*/amd/*/SDK/*) return 0 ;;
    */AMDDesignTools/*/Vitis/*|*/AMDDesignTools/*/SDK/*|*/amddesigntools/*/Vitis/*|*/amddesigntools/*/SDK/*) return 0 ;;
    *) return 1 ;;
  esac
}

discover_tool_in_roots() {
  local bin_name="$1"
  local reject_vivado_for_xsct="$2"
  local roots_csv="$3"
  shift 3
  local products=("$@")

  local IFS='|'
  read -r -a root_list <<< "$roots_csv"
  unset IFS

  local candidates=()
  for root in "${root_list[@]}"; do
    [ -n "$root" ] && [ -d "$root" ] || continue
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
    if [ -x "$root/bin/$bin_name" ]; then
      if [ "$reject_vivado_for_xsct" = "1" ] && [[ "$root/bin/$bin_name" == *"/Vivado/"* ]]; then
        continue
      fi
      candidates+=("$root/bin/$bin_name")
    fi
  done

  if [ "${#candidates[@]}" -gt 0 ]; then
    printf '%s\n' "${candidates[@]}" | sort -Vr | head -n 1
    return 0
  fi
  return 1
}

join_by_pipe() {
  local IFS='|'
  echo "$*"
}

discover_xilinx_tool() {
  local bin_name="$1"
  local reject_vivado_for_xsct="$2"
  shift 2
  local products=("$@")

  local p
  while IFS= read -r p; do
    [ -n "$p" ] && [ -x "$p" ] || continue
    if ! is_xilinx_tool_path "$p"; then
      log_warn "Ignoring non-Xilinx PATH $bin_name ($p)."
      continue
    fi
    if [ "$reject_vivado_for_xsct" = "1" ] && [[ "$p" == *"/Vivado/"* ]]; then
      log_warn "Ignoring PATH xsct inside Vivado ($p) for Vitis SDK; scanning Vitis/SDK installs..."
      continue
    fi
    echo "$p"
    return 0
  done < <(which -a "$bin_name" 2>/dev/null || true)

  discover_tool_in_roots "$bin_name" "$reject_vivado_for_xsct" "$(join_by_pipe "${SEARCH_ROOTS[@]}")" "${products[@]}"
}

discover_arm_gcc_in_roots() {
  local roots_csv="$1"
  local IFS='|'
  read -r -a root_list <<< "$roots_csv"
  unset IFS

  for root in "${root_list[@]}"; do
    [ -n "$root" ] && [ -d "$root" ] || continue
    local hit
    hit="$(find "$root" -maxdepth 8 -type f -name "arm-none-eabi-gcc" \( -path "*/Vitis/*gnu/aarch32/*/bin/arm-none-eabi-gcc" -o -path "*/SDK/*gnu/aarch32/*/bin/arm-none-eabi-gcc" -o -path "*/Vitis/*/gnu/aarch32/*/gcc-arm-none-eabi/bin/arm-none-eabi-gcc" \) 2>/dev/null | sort -Vr | head -n 1 || true)"
    if [ -n "$hit" ] && [ -x "$hit" ]; then
      echo "$hit"
      return 0
    fi
    if [ -x "$root/bin/arm-none-eabi-gcc" ] && is_xilinx_arm_gcc_path "$root/bin/arm-none-eabi-gcc"; then
      echo "$root/bin/arm-none-eabi-gcc"
      return 0
    fi
  done
  return 1
}

discover_arm_gcc() {
  local hit
  hit="$(discover_arm_gcc_in_roots "$(join_by_pipe "${SEARCH_ROOTS[@]}")" || true)"
  if [ -n "$hit" ]; then
    echo "$hit"
    return 0
  fi

  local p
  while IFS= read -r p; do
    [ -n "$p" ] && [ -x "$p" ] || continue
    if is_xilinx_arm_gcc_path "$p"; then
      echo "$p"
      return 0
    fi
    log_warn "Ignoring non-Xilinx arm-none-eabi-gcc on PATH ($p)."
  done < <(which -a arm-none-eabi-gcc 2>/dev/null || true)
  return 1
}

resolve_manual_tool_path() {
  local inp="$1"
  local bin_name="$2"
  [ -z "$inp" ] && return 1
  if [ -f "$inp" ] && [ -x "$inp" ]; then
    echo "$inp"
    return 0
  fi
  for d in "$inp" "$inp/bin"; do
    if [ -d "$d" ] && [ -f "$d/$bin_name" ] && [ -x "$d/$bin_name" ]; then
      echo "$d/$bin_name"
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

is_missing_core() {
  [ -z "$VIVADO_PATH" ] || { [ -z "$VITIS_PATH" ] && [ -z "$XSCT_PATH" ]; } || [ -z "$HW_SERVER_PATH" ] || [ -z "$BOOTGEN_PATH" ] || [ -z "$ARM_GCC_PATH" ]
}

if is_missing_core && [ "$CAN_PROMPT_INPUT" -eq 1 ]; then
  echo ""
  log_warn "Some AMD/Xilinx tools were not found automatically:"
  [ -z "$VIVADO_PATH" ] && echo -e "    ${YELLOW}- vivado${NC}"
  { [ -z "$VITIS_PATH" ] && [ -z "$XSCT_PATH" ]; } && echo -e "    ${YELLOW}- vitis / xsct${NC}"
  [ -z "$HW_SERVER_PATH" ] && echo -e "    ${YELLOW}- hw_server${NC}"
  [ -z "$BOOTGEN_PATH" ] && echo -e "    ${YELLOW}- bootgen${NC}"
  [ -z "$ARM_GCC_PATH" ] && echo -e "    ${YELLOW}- arm-none-eabi-gcc (inside Vitis/SDK)${NC}"
  echo ""
  echo "  Examples: /tools/AMDDesignTools/2025.2  |  /tools/Xilinx  |  /opt/AMDDesignTools/2025.2/Vivado/bin"
  echo "  Press Enter to skip and keep Mock Runner mode."

  while true; do
    USER_ROOT="$(read_optional_path "  Enter AMD/Xilinx installation folder (or Enter to skip)")"
    [ -z "$USER_ROOT" ] && break
    if [ ! -e "$USER_ROOT" ]; then
      echo -e "  ${RED}[!] Path does not exist: $USER_ROOT${NC}"
      continue
    fi
    NORM_ROOT="$(normalize_xilinx_root "$USER_ROOT")"
    PARENT_ROOT="$(dirname "$NORM_ROOT")"
    CUSTOM_CSV="$(join_by_pipe "$NORM_ROOT" "$USER_ROOT" "$PARENT_ROOT")"
    log_info "Re-scanning user path: $NORM_ROOT..."
    [ -z "$VIVADO_PATH" ]    && VIVADO_PATH="$(discover_tool_in_roots "vivado" "0" "$CUSTOM_CSV" "Vivado" || true)"
    [ -z "$XSCT_PATH" ]      && XSCT_PATH="$(discover_tool_in_roots "xsct" "1" "$CUSTOM_CSV" "Vitis" "SDK" || true)"
    [ -z "$VITIS_PATH" ]     && VITIS_PATH="$(discover_tool_in_roots "vitis" "0" "$CUSTOM_CSV" "Vitis" || true)"
    [ -z "$HW_SERVER_PATH" ] && HW_SERVER_PATH="$(discover_tool_in_roots "hw_server" "0" "$CUSTOM_CSV" "Vivado" "Vitis" "Vivado_Lab" "SDK" || true)"
    [ -z "$BOOTGEN_PATH" ]   && BOOTGEN_PATH="$(discover_tool_in_roots "bootgen" "0" "$CUSTOM_CSV" "Vitis" "Vivado" "SDK" || true)"
    [ -z "$ARM_GCC_PATH" ]   && ARM_GCC_PATH="$(discover_arm_gcc_in_roots "$CUSTOM_CSV" || true)"

    if ! is_missing_core; then
      log_ok "All core AMD/Xilinx tools located!"
      break
    fi
    log_warn "Still missing some tools after scanning that path."
    if ! confirm_step "  Try another AMD/Xilinx root folder?" 0; then
      break
    fi
  done

  if is_missing_core && confirm_step "  Specify individual paths for any still-missing tools?" 0; then
    prompt_single_tool() {
      local label="$1"
      local bin_name="$2"
      local example="$3"
      local is_arm_gcc="${4:-0}"
      while true; do
        local inp
        inp="$(read_optional_path "    $label path (e.g. $example, Enter to skip)")"
        [ -z "$inp" ] && { echo ""; return 0; }
        local resolved
        resolved="$(resolve_manual_tool_path "$inp" "$bin_name" || true)"
        if [ -z "$resolved" ]; then
          echo -e "    ${RED}[!] Could not find executable '$bin_name' at: $inp${NC}" >&2
          continue
        fi
        if [ "$is_arm_gcc" = "1" ] && ! is_xilinx_arm_gcc_path "$resolved"; then
          echo -e "    ${YELLOW}[!] Warning: '$resolved' does not look like a Xilinx/AMD Vitis toolchain.${NC}" >&2
          if ! confirm_step "    Use this arm-none-eabi-gcc anyway?" 0; then
            continue
          fi
        fi
        echo "$resolved"
        return 0
      done
    }

    [ -z "$VIVADO_PATH" ]    && VIVADO_PATH="$(prompt_single_tool "vivado" "vivado" "/tools/AMDDesignTools/2025.2/Vivado/bin")"
    [ -z "$VITIS_PATH" ]     && VITIS_PATH="$(prompt_single_tool "vitis" "vitis" "/tools/AMDDesignTools/2025.2/Vitis/bin")"
    [ -z "$XSCT_PATH" ]      && XSCT_PATH="$(prompt_single_tool "xsct (optional)" "xsct" "/tools/Xilinx/Vitis/2024.2/bin")"
    [ -z "$HW_SERVER_PATH" ] && HW_SERVER_PATH="$(prompt_single_tool "hw_server" "hw_server" "/tools/AMDDesignTools/2025.2/Vivado/bin")"
    [ -z "$BOOTGEN_PATH" ]   && BOOTGEN_PATH="$(prompt_single_tool "bootgen" "bootgen" "/tools/AMDDesignTools/2025.2/Vitis/bin")"
    [ -z "$ARM_GCC_PATH" ]   && ARM_GCC_PATH="$(prompt_single_tool "arm-none-eabi-gcc" "arm-none-eabi-gcc" "/tools/AMDDesignTools/2025.2/Vitis/gnu/aarch32/lin/gcc-arm-none-eabi/bin" "1")"
  fi
fi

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

# ==============================================================================
# Step 5/7: Live Execution Sanity Checks & OS Prerequisites
# ==============================================================================
log_step 5 7 "Running live CLI probes & environment hygiene checks"

VIVADO_EXEC_OK="false"
XSCT_EXEC_OK="false"
VITIS_EXEC_OK="false"
ARM_GCC_EXEC_OK="false"
WARNINGS=()

if [ -n "$VIVADO_PATH" ]; then
  log_info "Probing Vivado CLI ($VIVADO_PATH -version)..."
  set +e
  VIVADO_OUT="$(run_with_timeout 20 "$VIVADO_PATH" -version 2>&1)"
  VIV_RC=$?
  set -e
  VIVADO_BANNER="$(printf '%s\n' "$VIVADO_OUT" | head -n 3)"
  if [ "$VIV_RC" -eq 0 ] && [ -n "$VIVADO_BANNER" ]; then
    VIVADO_EXEC_OK="true"
    log_ok "Vivado verified: $(echo "$VIVADO_BANNER" | tr '\n' ' ')"
  else
    log_warn "Vivado binary exists ($VIVADO_PATH), but -version exited $VIV_RC."
    WARNINGS+=("Vivado failed -version check (rc=$VIV_RC). On Ubuntu/Debian install: sudo apt install libtinfo5 libncurses5 libxrender1 libxtst6 libxi6")
  fi
fi

if [ -n "$XSCT_PATH" ]; then
  log_info "Probing Vitis XSCT ($XSCT_PATH)..."
  TMP_XSCT_TCL="$ROOT_DIR/data/logs/_verify_xsct.tcl"
  printf 'puts "XSCT_VERIFY_OK"\nexit\n' > "$TMP_XSCT_TCL"
  set +e
  XSCT_OUT="$(run_with_timeout 25 "$XSCT_PATH" "$TMP_XSCT_TCL" 2>&1)"
  XSCT_RC=$?
  set -e
  rm -f "$TMP_XSCT_TCL"
  if [ "$XSCT_RC" -eq 0 ] && echo "$XSCT_OUT" | grep -q "XSCT_VERIFY_OK"; then
    XSCT_EXEC_OK="true"
    log_ok "Vitis XSCT verified cleanly"
  else
    log_warn "XSCT binary exists ($XSCT_PATH), but probe returned rc=$XSCT_RC."
    WARNINGS+=("XSCT failed script probe (rc=$XSCT_RC).")
  fi
elif [ -n "$VITIS_PATH" ]; then
  log_info "Probing Vitis Unified CLI ($VITIS_PATH --version)..."
  set +e
  VITIS_OUT="$(run_with_timeout 20 "$VITIS_PATH" --version 2>&1)"
  VITIS_RC=$?
  set -e
  if [ "$VITIS_RC" -eq 0 ]; then
    VITIS_EXEC_OK="true"
    log_ok "Vitis CLI verified: $(echo "$VITIS_OUT" | head -n 1)"
  else
    log_info "Vitis binary present ($VITIS_PATH); --version exited $VITIS_RC (classic xsct not shipped in Vitis 2025.1+)."
  fi
fi

if [ -n "$ARM_GCC_PATH" ]; then
  log_info "Probing ARM GCC ($ARM_GCC_PATH --version)..."
  set +e
  GCC_OUT="$(run_with_timeout 10 "$ARM_GCC_PATH" --version 2>&1)"
  GCC_RC=$?
  set -e
  if [ "$GCC_RC" -eq 0 ]; then
    ARM_GCC_EXEC_OK="true"
    log_ok "ARM GCC verified: $(echo "$GCC_OUT" | head -n 1)"
  else
    log_warn "ARM GCC binary found ($ARM_GCC_PATH), but --version exited $GCC_RC."
    WARNINGS+=("ARM GCC failed --version check (rc=$GCC_RC).")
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
  echo -e "  ${CYAN}Note: AMD Vitis 2025.1+ detected without classic 'xsct'. Vivado synthesis, bootgen, and JTAG programming work directly; Vitis 2022.1-2024.2 is optional for legacy xsct automation.${NC}"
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
    if ls /mnt/*/Xilinx/Vivado/*/bin/vivado.bat >/dev/null 2>&1 || ls /mnt/*/AMD/*/Vivado/bin/vivado.bat >/dev/null 2>&1 || ls /mnt/*/AMDDesignTools/*/Vivado/bin/vivado.bat >/dev/null 2>&1; then
      MSG="WSL2 detected with Windows AMD/Xilinx Vivado (.bat) on /mnt/*. For Real CLI + Windows USB JTAG/UART, run scripts/install.ps1 natively in Windows PowerShell."
      log_warn "$MSG"
      WARNINGS+=("$MSG")
    fi
  fi
fi

# ==============================================================================
# Step 6/7: Update .env Safely & Write Diagnostics Report
# ==============================================================================
log_step 6 7 "Saving configuration (.env) and diagnostics report"

ENV_FILE="$ROOT_DIR/.env"
if [ ! -f "$ENV_FILE" ]; then
  cp "$ROOT_DIR/.env.example" "$ENV_FILE"
fi

sync_env_tool() {
  local key="$1"
  local val="$2"
  local strict_arm="${3:-0}"
  node -e '
    const fs = require("fs");
    const file = process.argv[1], key = process.argv[2], val = process.argv[3], strictArm = process.argv[4] === "1";
    const xilArmRe = /[/\\](Xilinx|AMD|AMDDesignTools)[/\\].*[/\\](Vitis|SDK)[/\\]|[/\\](Vitis|SDK)[/\\].*[/\\]gnu[/\\]aarch32[/\\]/i;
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
        if (prev && (!fs.existsSync(prev) || (strictArm && !xilArmRe.test(prev)))) {
          const reason = !fs.existsSync(prev) ? "cleared missing path" : "cleared non-Xilinx toolchain";
          txt = txt.replace(activeRe, "# " + key + "=\"" + prev + "\" # " + reason);
        }
      }
    }
    fs.writeFileSync(file, txt, "utf8");
  ' "$ENV_FILE" "$key" "$val" "$strict_arm"
}

sync_env_tool "VIVADO_BIN"    "$VIVADO_PATH"
sync_env_tool "XSCT_BIN"      "$XSCT_PATH"
sync_env_tool "VITIS_BIN"     "$VITIS_PATH"
sync_env_tool "HW_SERVER_BIN" "$HW_SERVER_PATH"
sync_env_tool "BOOTGEN_BIN"   "$BOOTGEN_PATH"
sync_env_tool "ARM_GCC_BIN"   "$ARM_GCC_PATH" "1"
sync_env_tool "SSH_BIN"       "$SSH_PATH"
log_ok "Synchronized .env toolchain configuration"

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
    vitisExecOk: process.argv[7] === "true",
    hwServerPath: process.argv[8] || null,
    bootgenPath: process.argv[9] || null,
    armGccPath: process.argv[10] || null,
    armGccExecOk: process.argv[11] === "true",
    warnings: process.argv.slice(12).filter(Boolean),
  };
  fs.writeFileSync(process.argv[1] + "/data/logs/install-verify.json", JSON.stringify(report, null, 2));
' "$ROOT_DIR" "$VIVADO_PATH" "$VIVADO_EXEC_OK" "$XSCT_PATH" "$XSCT_EXEC_OK" "$VITIS_PATH" "$VITIS_EXEC_OK" "$HW_SERVER_PATH" "$BOOTGEN_PATH" "$ARM_GCC_PATH" "$ARM_GCC_EXEC_OK" ${WARNINGS[@]+"${WARNINGS[@]}"}
log_ok "Saved install diagnostics report ($VERIFY_JSON)"

# ==============================================================================
# Step 7/7: Verify TypeScript Typecheck & Vite Production Bundle
# ==============================================================================
log_step 7 7 "Verifying TypeScript types & production build"

if confirm_step "Run TypeScript check (npm run lint) and production build (npm run build)?" 1; then
  log_info "Verifying TypeScript types (npm run lint)..."
  npm run lint 2>&1 | tee -a "$INSTALL_LOG"
  log_ok "TypeScript check passed"

  log_info "Verifying production frontend bundle (npm run build)..."
  npm run build 2>&1 | tee -a "$INSTALL_LOG"
  log_ok "Vite build succeeded (dist/)"
else
  log_warn "Skipped lint/build step by user choice."
fi

echo ""
echo -e "${GREEN}${BOLD}==================================================================${NC}"
echo -e "${GREEN}${BOLD}  Setup Complete!${NC}"
echo -e "${GREEN}${BOLD}==================================================================${NC}"
echo "  Start development server : npm run dev"
echo "  Start production server  : npm run start"
echo "  Open IDE in browser      : http://localhost:3000"
echo "  Install trace log        : $INSTALL_LOG"
echo "  Verify report JSON       : $VERIFY_JSON"
if [ -n "$VIVADO_PATH" ] && { [ -n "$XSCT_PATH" ] || [ -n "$VITIS_PATH" ]; }; then
  echo -e "  ${GREEN}Real CLI Ready:${NC} Switch 'Vivado / Vitis Execution Mode' to 'Real Local CLI' in Target & Flash Settings."
else
  echo -e "  ${YELLOW}Note:${NC} AMD Vivado/Vitis were not both detected. Mock Runner works immediately; re-run this script anytime after installing them."
fi
echo ""
