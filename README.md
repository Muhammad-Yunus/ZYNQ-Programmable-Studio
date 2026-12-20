<div align="center">

<img src="docs/app-icon.svg" width="84" height="84" alt="ZYNQ Programmable Studio icon" />

# ZYNQ Programmable Studio

**Visual FPGA Hardware & FreeRTOS Firmware IDE for Xilinx Zynq-7010 (`EBAZ4205`)**

Design PL bitstreams, wire AXI-Stream/MM & FreeRTOS PS tasks with Vivado-style orthogonal schematics, inspect interactive EBAZ4205 pinouts, synthesize Verilog + Vivado TCL/XDC, compile FreeRTOS ELF binaries via Vitis XSCT, program targets through Xilinx JTAG Debug Probes (`hw_server`), and debug live USB-UART output via the built-in Web Serial Client.

[![Target Board](https://img.shields.io/badge/Target-EBAZ4205%20(XC7Z010--CLG400)-0F6CBD?style=for-the-badge&logo=amd&logoColor=white)](src/shared/ebaz4205Pins.ts)
[![RTOS](https://img.shields.io/badge/PS%20Firmware-FreeRTOS%20v10.4.3-107C10?style=for-the-badge)](server/toolchain/codeGenerator.ts)
[![JTAG](https://img.shields.io/badge/Debug%20Probe-Xilinx%20hw__server%20JTAG-D83B01?style=for-the-badge)](server/toolchain/realToolchainRunner.ts)
[![Serial](https://img.shields.io/badge/Console-Web%20Serial%20(115200%208N1)-6B21A8?style=for-the-badge)](src/components/SerialClientView.tsx)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](tsconfig.json)
[![Fluent UI](https://img.shields.io/badge/UI-Fluent%20UI%209%20%2B%20Tailwind%20v4-0078D4?style=for-the-badge)](src/theme/fluentTheme.ts)
[![SQLite](https://img.shields.io/badge/DB-SQLite%20%2B%20Drizzle%20ORM-003B57?style=for-the-badge&logo=sqlite&logoColor=white)](server/db/schema.ts)

</div>

---

## Screenshots

### Main Workspace — Orthogonal Interconnect Schematic & EBAZ4205 Board Pinout
> Vivado-style 90° orthogonal interconnect schematic (`adc_fft_accel.hwh`) paired with the compact interactive EBAZ4205 PCB pinout diagram, live active pin list, and dockable Build & Flash Log.

![ZYNQ Programmable Studio Main Workspace](docs/studio-main.png)

### Code Generation & Workspace Explorer
> Split view featuring live generated FreeRTOS C firmware (`src/adc_fft_accel.c`), per-block PL Verilog & Vitis C drivers, Vivado TCL block designs, XDC constraints, and Xilinx JTAG scripts.

![ZYNQ Programmable Studio Code & RTL View](docs/studio-code-view.png)

### Node Properties & Multi-Pin Physical Pinout (`ADC_Capture_IP`)
> Configure block parameters, edit multiple left-side input / right-side output ports, inspect per-block Verilog / Vitis C drivers, and map real multi-pin hardware interfaces (e.g., 14-pin AD9226 `D[11:0] + CLK + OTR`) across `DATA1` / `DATA2` / `DATA3`.

![ZYNQ Programmable Studio Node Properties & Pinout](docs/studio-node-properties.png)

### Target Board, JTAG Probe & Host Toolchain Settings
> Configure Xilinx `hw_server` JTAG URL, UART serial console hint, Real/Mock execution mode, scan JTAG probes, verify local CLI binaries (`vivado`, `vitis`, `xsct`, `hw_server`, `bootgen`, `arm-none-eabi-gcc`), and review recent build runs.

![ZYNQ Programmable Studio Target & Flash Settings](docs/studio-target-settings.png)

### Workspaces Dashboard & 20 Preset Blueprints
> Browse, filter, duplicate, and launch 20 pre-built EBAZ4205 Zynq-7010 hardware + FreeRTOS projects from the unified workspace dashboard.

![ZYNQ Programmable Studio Workspaces Dashboard](docs/studio-workspaces.png)

---

## Key Highlights

- **57 PL & PS Building Blocks** — `45 PL` FPGA fabric blocks (Verilog RTL + Xilinx Catalog IPs for DSP, SDR DDC/DUC, ADC/DAC, Audio I2S/TDM, HDMI/DVI, EMIO Ethernet, PWM, DMA) and `12 PS` FreeRTOS ARM Cortex-A9 modules (`ps7_cortexa9`, NEON FFT, CMA DMA heaps, lwIP UDP/TCP, FatFs SD, Telemetry).
- **20 Pre-Built EBAZ4205 Preset Projects** — Ready-to-open workflows spanning HF SDR Receivers, Audio Mixers, Sobel Edge Vision, Dual-ADC Capture, Motor PWM, and Networked Telemetry.
- **Zoomable Schematic & Interactive EBAZ4205 Pinout** — Smooth mouse-wheel zoom/pan Vivado-style orthogonal interconnect canvas (left inputs, right outputs, bus/scalar widths, multi-drop junction dots), full `.bit`/`.hwh` import with binary sync validation (`0xAA995566`), and compact real PCB photo with zoom-safe SVG leader lines mapping `DATA1`, `DATA2`, `DATA3`, `EMIO GMII`, `SD Card`, `LEDs`, `FAN`, `RTC DS1307`, and `JTAG`.
- **Full Vivado & Vitis Codegen** — Generates synthesizable Verilog (`rtl/*.v`), Vivado Block Design (`design_1.tcl` with `synth_1`/`impl_1` completion guards), physical constraints (`ebaz4205.xdc`), self-contained FreeRTOS C (`src/*.c`), Vitis XSCT build (`vitis_build.tcl`), Vivado Hardware Manager JTAG script (`program_pl_jtag.tcl`), Vitis XSCT JTAG deploy (`flash_jtag.tcl`), and `Makefile`.
- **Xilinx JTAG Debug Probe Pipeline (`hw_server`)** — Live **Scan JTAG Probes**, **Program PL (JTAG)** (`program_hw_devices` for `xc7z010` / `xsct fpga -file` fallback), and **Deploy & Run (JTAG)** (`rst -system` → `fpga -file` → `ps7_init` / `ps7_post_config` → `rst -processor` → `dow ebaz_freertos.elf` → `con` → `disconnect`).
- **Built-in Web Serial Client (`UART1`)** — Connect directly from Chrome/Edge to EBAZ4205 `ps7_uart_1` (`115200 8N1` or custom baud rates) with USB VID:PID detection, `DTR`/`RTS` controls, ASCII/HEX RX toggle, timestamps, TX history, raw HEX TX, and `.log` download.
- **Windows-Hardened Backend & Comprehensive Trace Logging** — File-based `.tcl` invocation (avoids `cmd.exe` quoting issues with `.bat`), `taskkill /T /F` tree cleanup on timeout, `Path`/`PATH` safe merging, `ARTIFACTS_DIR` short-path support for Windows `MAX_PATH`, rotating server logs (`data/logs/backend.log`), per-run disk logs (`build/run_<id>_*.log`), `GET /api/diagnostics`, and 1-click **`Export .log`** in the IDE terminal.

---

## Project Structure

```text
zynq-programmable-studio/
├── docs/                           # README screenshots & hardware reference images
├── public/
│   └── assets/
│       └── ebaz4205-board.jpg      # EBAZ4205 PCB photo used by Board & Pinout View
├── scripts/
│   ├── install.sh                  # Linux/macOS/WSL2 full installer & Vivado/Vitis auto-discovery
│   └── install.ps1                 # Windows PowerShell installer (Registry + Shortcuts + Drive discovery)
├── server/
│   ├── db/
│   │   ├── index.ts                # SQLite (better-sqlite3) connection & auto-migration bootstrap
│   │   ├── schema.ts               # Drizzle ORM tables (projects, project_graphs, pin_mappings, build_runs)
│   │   └── seed.ts                 # Seeds 20 EBAZ4205 preset projects on first boot
│   ├── toolchain/
│   │   ├── buildBus.ts             # EventEmitter streaming build/flash logs over SSE
│   │   ├── codeGenerator.ts        # Generates C, design_1.tcl, XDC, vitis_build.tcl, JTAG TCLs & Makefile
│   │   ├── verilogTemplates.ts     # 22 synthesizable Verilog-2001 PL RTL modules with AXIS/AXI pragmas
│   │   ├── realToolchainRunner.ts  # Auto-discovers & spawns vivado, xsct, hw_server, bootgen, arm-gcc
│   │   ├── mockVivadoRunner.ts     # Simulated Vivado synthesis runner
│   │   └── mockVitisRunner.ts      # Simulated Vitis SDK & JTAG flash runner
│   ├── index.ts                    # Express REST, SSE & /api/diagnostics endpoints
│   └── logger.ts                   # Structured logger, log rotation (data/logs/backend.log) & Express trace middleware
├── src/
│   ├── api/client.ts               # Typed frontend API, JTAG probe scan & EventSource log subscriber
│   ├── components/
│   │   ├── BlockLibraryDrawer.tsx  # Searchable 57-block PL/PS IP catalog
│   │   ├── BoardPinoutPanel.tsx    # Zoom-safe EBAZ4205 PCB pin mapping overlay
│   │   ├── CodePanel.tsx           # Workspace explorer & source viewer (RTL, C, TCL, XDC, JTAG scripts)
│   │   ├── PropertiesPanel.tsx     # Node register/clock/DMA parameter inspector
│   │   ├── SchematicCanvas.tsx     # Mouse-wheel zoomable Vivado-style orthogonal node graph editor + Auto-Layout
│   │   ├── SerialClientView.tsx    # Web Serial API USB-UART live console (ASCII/HEX, DTR/RTS, TX/RX)
│   │   ├── StudioShell.tsx         # IDE shell, top JTAG/SDK actions, left rail & live status bar
│   │   ├── TargetSettingsPanel.tsx # hw_server URL, Scan JTAG Probes, Real/Mock toggle & Toolchain Detection
│   │   └── TerminalPanel.tsx       # Output, Build & Flash Log (Export .log), Serial Client, AXI Address Map & live Waveform/FFT
│   ├── pages/
│   │   ├── ProjectDashboard.tsx    # Project launcher & 20-preset gallery
│   │   └── StudioEditor.tsx        # Split/Graph/Code workspace orchestrator
│   ├── shared/
│   │   ├── blockTemplates.ts       # Definitions for 45 PL + 12 PS blocks
│   │   ├── ebaz4205Pins.ts         # XC7Z010-CLG400 header pin database
│   │   ├── presetProjects.ts       # 20 complete schematic + pinout presets
│   │   └── types.ts                # Shared TypeScript interfaces across client & server
│   ├── theme/fluentTheme.ts        # Custom Fluent UI 9 light theme tokens
│   ├── App.tsx                     # Router & FluentProvider root
│   └── main.tsx                    # React 19 entry point
├── server.ts                       # Cross-platform Express + lazy Vite server (port 3000)
├── drizzle.config.ts               # Drizzle SQLite configuration
├── vite.config.ts                  # Vite bundler & Tailwind v4 configuration
├── .env.example                    # Optional Xilinx CLI paths & Windows ARTIFACTS_DIR override
└── package.json
```

---

## System Architecture

```mermaid
flowchart LR
    subgraph Client["Frontend IDE (React 19 + Fluent UI 9)"]
        UI_Graph["SchematicCanvas\n(Mouse-Wheel Zoom & Auto-Layout)"]
        UI_Pins["BoardPinoutPanel\n(EBAZ4205 PCB Overlay)"]
        UI_Code["CodePanel\n(RTL, C, TCL, XDC, JTAG Scripts)"]
        UI_Term["TerminalPanel\n(SSE Logs, AXI Map, Web Serial Client)"]
    end

    subgraph Server["Backend Server (Express + Node.js :3000)"]
        API["REST, Diagnostics & SSE API\n(/api/projects, /build, /toolchain, /diagnostics)"]
        DB[("SQLite + Drizzle ORM\ndata/zynqflow.db")]
        Codegen["Codegen & RTL Engine\n(verilogTemplates + codeGenerator)"]
        Logs["Logger & BuildBus\n(data/logs/backend.log + SSE)"]
        Runner{"Toolchain Mode"}
        Mock["Mock Runners\n(Instant Simulation)"]
        Real["Real Toolchain Runner\n(Windows-Safe Spawn + Pre/Post-Flight)"]
    end

    subgraph HostTools["Host PC Xilinx CLI & Target Hardware"]
        Vivado["vivado -mode batch\n-> .bit + .xsa"]
        Vitis["xsct vitis_build.tcl + bootgen\n-> .elf + BOOT.BIN"]
        HwSrv["Xilinx hw_server JTAG Probe\n(program_pl_jtag.tcl / flash_jtag.tcl)"]
        Target["EBAZ4205 (XC7Z010-CLG400)\nJTAG Probe + USB-UART1 Serial"]
    end

    UI_Graph & UI_Pins --> API
    API --> DB
    API --> Codegen
    Codegen --> UI_Code
    API --> Runner
    Runner -->|mock| Mock --> Logs
    Runner -->|real| Real --> Vivado --> Vitis --> HwSrv --> Target
    Real --> Logs --> UI_Term
    Target -.->|Web Serial USB-UART| UI_Term
```

### Architecture Flow
1. **Schematic & Constraints Persistence**: Canvas graphs (`nodesJson`, `edgesJson`), pin assignments (`pin_mappings`), target JTAG `hw_server` URL (`jtag_server`), and build traces are stored in SQLite (`data/zynqflow.db`) via Drizzle ORM.
2. **Deterministic Hardware/Software Codegen**: Every graph, pin, or target update regenerates `rtl/*.v`, `design_1.tcl`, `ebaz4205.xdc`, `src/<project>.c`, `vitis_build.tcl`, `program_pl_jtag.tcl`, `flash_jtag.tcl`, and `Makefile`.
3. **Cross-Platform Real CLI Dispatch & Diagnostics**: In **Real Local CLI** mode, the backend exports artifacts into `ARTIFACTS_DIR` (or `data/artifacts/<projectId>/`), runs pre-flight environment/input checks, executes `vivado` / `xsct` / `bootgen` via file-based Tcl scripts (`shell: false`, Windows `Path`-safe env, carry-buffered pipes, and `taskkill` tree cleanup), verifies output artifacts in post-flight, and persists full logs to `data/logs/backend.log` and `build/run_<buildId>_*.log` while streaming live via SSE.
4. **Direct JTAG & Browser USB-UART**: Bitstream-only flashing runs Vivado Hardware Manager (`program_pl_jtag.tcl`), full PL + FreeRTOS deploy runs Vitis XSCT (`flash_jtag.tcl`), and live UART1 console I/O runs directly in Chromium via the **Web Serial Client**.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript, Fluent UI 9 (`@fluentui/react-components`, `@fluentui/react-icons`), Tailwind CSS v4, React Router v7, Web Serial API |
| **Backend** | Node.js 20+, Express 4, `tsx`, Server-Sent Events (SSE), structured file/HTTP logger (`server/logger.ts`), `child_process.spawn` (`shell: false`) |
| **Database & ORM** | SQLite (`better-sqlite3`, WAL mode), Drizzle ORM + Drizzle Kit |
| **Build & Bundling** | Vite 8, `@tailwindcss/vite`, TypeScript compiler (`tsc --noEmit`) |
| **FPGA / Embedded Target** | Xilinx Vivado (`design_1.tcl` + `program_pl_jtag.tcl`), Vitis / XSCT (`vitis_build.tcl` + `flash_jtag.tcl`), `hw_server`, Bootgen (`BOOT.BIN`), FreeRTOS v10.4.3 (`ps7_cortexa9_0`), `arm-none-eabi-gcc` |

---

## How to Build

### Prerequisites
- **Node.js v20+ LTS** and **npm**
- Native C++ build tools (`build-essential` + `python3` on Linux; Visual Studio Build Tools C++ on Windows) if `better-sqlite3` prebuilt binaries are unavailable for your Node ABI
- **Xilinx Vivado & Vitis** (discovery-only; required only for **Real Local CLI** mode — **Mock Runner** works immediately without Xilinx software)
- **Chromium Browser (Chrome / Edge)** on `http://localhost:3000` or HTTPS to use the **Web Serial Client**

### 1. Interactive CLI Installer (Recommended — No Manual `npm install` Needed)

Run the standalone step-by-step installer directly. It checks system prerequisites (Node.js ≥ 20, npm, Python 3, C++ build tools, disk space), asks for confirmation before installing missing packages (automatically handling `--legacy-peer-deps` fallback), verifies `better-sqlite3` and SQLite/codegen bootstrap (`data/zynqflow.db`), searches for AMD/Xilinx **Vivado & Vitis** (including **AMD 2025.x `AMDDesignTools\2025.2\{Vivado,Vitis}\bin`** and classic `Xilinx` layouts while strictly ignoring non-Xilinx toolchains like `STM32CubeIDE`), **pauses to ask you for the real path if any tool isn't found**, runs live CLI probes, syncs `.env`, and optionally verifies `lint` + `build`.

- **Windows (`scripts/install.ps1`)** inspects `PATH`, `XILINX_*` env vars, **Windows Registry Uninstall keys**, **Start Menu shortcuts**, and all local drives (`C:`–`Z:`), including `C:\AMDDesignTools\2025.2\Vivado\bin`, `C:\AMDDesignTools\2025.2\Vitis\bin`, `Vivado_Lab`, `SDK`, and Xilinx `arm-none-eabi-gcc.exe`. Supports `-Yes` and `-NonInteractive`.
- **Linux / macOS / WSL2 (`scripts/install.sh`)** inspects `PATH`, `XILINX_*` env vars, `/tools`, `/opt`, `/usr/local`, `/data`, and `$HOME` across `AMDDesignTools`, `AMD`, and `Xilinx` layouts. Supports `--yes` / `-y` and `--non-interactive`.

**Windows (PowerShell):**
```powershell
git clone <your-repo-url>
cd zynq-programmable-studio
powershell -ExecutionPolicy Bypass -File scripts/install.ps1
```

**Linux / macOS / WSL2 (Bash):**
```bash
git clone <your-repo-url>
cd zynq-programmable-studio
bash scripts/install.sh
```

> **Windows Tip (`MAX_PATH`):** If your repo lives in a deeply nested folder on Windows, set a short workspace path in `.env` such as `ARTIFACTS_DIR="C:\\zynq_ws"` to avoid Vivado/Vitis 260-character path limits.

### 2. Run the Application

**Development mode (Express API + Vite middleware on port 3000):**
```bash
npm run dev
```

**Production build & server (cross-platform Linux/macOS/Windows):**
```bash
npm run build
npm run start
```

Open **`http://localhost:3000`** in Chrome or Edge.

---

## How to Deploy

### A. Programming & Debugging EBAZ4205 Hardware via Xilinx JTAG & Serial Client

1. **Verify Host Toolchain & Probe Connection**
   Open any project -> open **Target & Flash Settings** -> check **Host PC Toolchain Detection** (`vivado`, `xsct`, `hw_server`, `bootgen`, `arm-none-eabi-gcc`) and click **Verify Live CLI** (`POST /api/toolchain/verify`) to test live Vivado/XSCT/ARM-GCC execution and workspace path hygiene. Set **Xilinx JTAG hw_server URL** (default `tcp:127.0.0.1:3121` or `auto`) and click **Scan JTAG Probes** to confirm your Digilent/Xilinx JTAG chain (`arm_dap_0`, `xc7z010_1`).
2. **Enable Real Local CLI**
   Toggle **Vivado / Vitis Execution Mode** to **Real Local CLI** and click **Save Target Settings**.
3. **Synthesize PL Bitstream (`Vivado`) or Upload Prebuilt `.bit`/`.hwh`**
   Click **Vivado Bitstream** in the canvas toolbar (exports `build/<project>.bit` + `build/<project>.xsa`), or click **Upload .bit/.hwh** to import an existing Xilinx `.bit`/`.hwh`.
4. **Compile PS Firmware (`Vitis XSCT` + `Bootgen`)**
   Click **Build (C/C++ SDK)** in the top bar. `xsct vitis_build.tcl` configures the FreeRTOS BSP (`ps7_uart_1`), compiles `src/<project>.c` into `build/ebaz_freertos.elf`, and packages `build/BOOT.BIN` via `bootgen` when FSBL is generated.
5. **Flash via Xilinx Debug Probe JTAG**
   - **`Program PL (JTAG)`** — Programs only the FPGA fabric bitstream (`program_pl_jtag.tcl` via Vivado Hardware Manager, or `xsct` `fpga -file` fallback).
   - **`Deploy & Run (JTAG)`** — Executes the full Vitis XSCT JTAG sequence (`flash_jtag.tcl`): system reset → PL bitstream load → `ps7_init` + `ps7_post_config` → processor reset → ELF download → `con` → clean `disconnect`.
   - **MicroSD Boot (`BOOT.BIN`)** — Copy `BOOT.BIN` from `build/` to a FAT32 microSD card for standalone boot.
6. **Monitor Target Firmware in `Serial Client`**
   Switch to the **Serial Client** tab in the bottom terminal (or click the Serial icon on the left rail), click **Connect Serial**, choose your USB-UART adapter (`115200 8N1`), and inspect live FreeRTOS `ps7_uart_1` output or send ASCII/HEX commands.
7. **Trace Issues Quickly**
   Click **Export .log** in **Build & Flash Log**, inspect `build/run_<buildId>_*.log` and `data/logs/backend.log`, or query `GET /api/diagnostics` for host platform, resolved binary paths, and recent server traces.

### B. Deploying the ZYNQ Programmable Studio Web Server

```bash
npm ci --omit=dev
npm run build
npm run start
```

> **Note:** Real Vivado/Vitis builds and physical JTAG probe operations require running the server on the workstation connected to your Xilinx tools and JTAG Debug Probe.
