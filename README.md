<div align="center">

# ZynqFlow Studio

**Visual FPGA Hardware & FreeRTOS Firmware IDE for Xilinx Zynq-7010 (`EBAZ4205`)**

Design PL bitstreams, wire AXI-Stream/MM & FreeRTOS PS tasks with smooth Bezier schematics, inspect interactive EBAZ4205 pinouts, synthesize Verilog + Vivado TCL/XDC, compile FreeRTOS ELF binaries via Vitis XSCT, and deploy over JTAG or SSH.

[![Target Board](https://img.shields.io/badge/Target-EBAZ4205%20(XC7Z010--CLG400)-0F6CBD?style=for-the-badge&logo=amd&logoColor=white)](docs/ebaz4205-pinout-reference.png)
[![RTOS](https://img.shields.io/badge/PS%20Firmware-FreeRTOS%20v10.4.3-107C10?style=for-the-badge)](server/toolchain/codeGenerator.ts)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](tsconfig.json)
[![Fluent UI](https://img.shields.io/badge/UI-Fluent%20UI%209%20%2B%20Tailwind%20v4-0078D4?style=for-the-badge)](src/theme/fluentTheme.ts)
[![SQLite](https://img.shields.io/badge/DB-SQLite%20%2B%20Drizzle%20ORM-003B57?style=for-the-badge&logo=sqlite&logoColor=white)](server/db/schema.ts)
[![Toolchain](https://img.shields.io/badge/Toolchain-Vivado%20%7C%20Vitis%20XSCT%20%7C%20Bootgen-EE0000?style=for-the-badge)](server/toolchain/realToolchainRunner.ts)

</div>

---

## Highlights

- **57 PL & PS Building Blocks** — `45 PL` FPGA fabric blocks (Verilog RTL + Xilinx Catalog IPs for DSP, SDR DDC/DUC, ADC/DAC, Audio I2S/TDM, HDMI/DVI, EMIO Ethernet, PWM, DMA) and `12 PS` FreeRTOS ARM Cortex-A9 modules (`ps7_cortexa9`, NEON FFT, CMA DMA heaps, lwIP UDP/TCP, FatFs SD, Telemetry).
- **20 Pre-Built EBAZ4205 Preset Projects** — Ready-to-open workflows spanning HF SDR Receivers, Audio Mixers, Sobel Edge Vision, Dual-ADC Capture, Motor PWM, and Networked Telemetry.
- **Interactive EBAZ4205 Board & Pinout Overlay** — Real PCB photo with zoom-safe SVG leader lines mapping `DATA1`, `DATA2`, `DATA3`, `EMIO GMII`, `SD Card`, `LEDs`, `FAN`, `RTC DS1307`, and `JTAG`.
- **Full Workspace Codegen** — Generates synthesizable Verilog (`rtl/*.v`), Vivado Block Design (`design_1.tcl`), physical constraints (`ebaz4205.xdc`), self-contained FreeRTOS C (`src/*.c`), Vitis XSCT build (`vitis_build.tcl`), `flash_jtag.tcl`, and `Makefile`.
- **Dual Execution Modes** — Instant **Mock Runner** for browser prototyping and **Real Local CLI** for invoking locally installed Xilinx `vivado`, `xsct`, `vitis`, `bootgen`, and `ssh`/`scp`.

---

## Screenshots

### 1. Visual Node Graph, Interactive EBAZ4205 Pinout Overlay & Live Build Log
> Smooth Bezier interconnect schematic paired with zoom-synchronized EBAZ4205 PCB pin mapping, live properties inspector, and SSE build terminal.

![ZynqFlow Studio Board & Pinout View](docs/studio-board-pinout.png)

### 2. Multi-File Workspace Explorer (`rtl/*.v`, `design_1.tcl`, `ebaz4205.xdc`, FreeRTOS C)
> Live generated Verilog RTL modules, Vivado TCL block designs, XDC constraints, and Vitis XSCT build artifacts.

![ZynqFlow Studio Code Generation & RTL Explorer](docs/studio-rtl-codegen.png)

<details>
<summary><strong>More Views: SDR DDC Schematic &amp; EBAZ4205 Hardware Pinout Reference</strong></summary>

| SDR HF DDC Receiver Schematic | EBAZ4205 Hardware Pinout Reference |
| :---: | :---: |
| ![SDR Schematic](docs/studio-sdr-schematic.png) | ![EBAZ4205 Pinout](docs/ebaz4205-pinout-reference.png) |

</details>

---

## Project Structure

```text
zynqflow-studio/
├── docs/                           # README screenshots & EBAZ4205 hardware reference images
├── public/
│   └── assets/
│       └── ebaz4205-board.jpg      # EBAZ4205 PCB photo used by Board & Pinout View
├── scripts/
│   ├── install.sh                  # Linux/macOS/WSL full installer & Vivado/Vitis auto-discovery
│   └── install.ps1                 # Windows PowerShell installer & Vivado/Vitis auto-discovery
├── server/
│   ├── db/
│   │   ├── index.ts                # SQLite (better-sqlite3) connection & schema bootstrap
│   │   ├── schema.ts               # Drizzle ORM tables (projects, project_graphs, pin_mappings, build_runs)
│   │   └── seed.ts                 # Seeds 20 EBAZ4205 preset projects on first boot
│   ├── toolchain/
│   │   ├── buildBus.ts             # In-memory EventEmitter streaming build logs over SSE
│   │   ├── codeGenerator.ts        # Generates C, design_1.tcl, ebaz4205.xdc, vitis_build.tcl, JTAG TCL & Makefile
│   │   ├── verilogTemplates.ts     # 22 synthesizable Verilog-2001 PL RTL modules with AXIS/AXI pragmas
│   │   ├── realToolchainRunner.ts  # Auto-discovers & spawns vivado, xsct, bootgen, scp/ssh
│   │   ├── mockVivadoRunner.ts     # Simulated Vivado synthesis runner
│   │   └── mockVitisRunner.ts      # Simulated Vitis SDK & flash runner
│   └── index.ts                    # Express REST + SSE /api routes
├── src/
│   ├── api/client.ts               # Typed frontend API & EventSource log subscriber
│   ├── components/
│   │   ├── BlockLibraryDrawer.tsx  # Searchable 57-block PL/PS IP catalog
│   │   ├── BoardPinoutPanel.tsx    # Zoom-safe EBAZ4205 PCB pin mapping overlay
│   │   ├── CodePanel.tsx           # Workspace file explorer & source viewer
│   │   ├── PropertiesPanel.tsx     # Node register/clock/DMA parameter inspector
│   │   ├── SchematicCanvas.tsx     # Cubic Bezier node graph editor + Auto-Layout
│   │   ├── StudioShell.tsx         # IDE navigation shell & toolbar actions
│   │   ├── TargetSettingsPanel.tsx # Real/Mock toggle & Host PC Toolchain Detection card
│   │   └── TerminalPanel.tsx       # Live build logs, AXI bus monitor & telemetry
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
├── server.ts                       # Full-stack Express + Vite middleware server (port 3000)
├── drizzle.config.ts               # Drizzle SQLite configuration
├── vite.config.ts                  # Vite bundler & Tailwind v4 configuration
├── .env.example                    # Environment & optional Vivado/Vitis binary path overrides
└── package.json
```

---

## System Architecture

```mermaid
flowchart LR
    subgraph Client["Frontend IDE (React 19 + Fluent UI 9)"]
        UI_Graph["SchematicCanvas\n(Bezier Nodes & Auto-Layout)"]
        UI_Pins["BoardPinoutPanel\n(EBAZ4205 PCB Overlay)"]
        UI_Code["CodePanel\n(rtl/*.v, TCL, XDC, C)"]
        UI_Term["TerminalPanel\n(SSE Live Stream)"]
    end

    subgraph Server["Backend Server (Express + Node.js :3000)"]
        API["REST & SSE API\n(/api/projects, /build, /toolchain)"]
        DB[("SQLite + Drizzle ORM\ndata/zynqflow.db")]
        Codegen["Codegen & RTL Engine\n(verilogTemplates + codeGenerator)"]
        Bus["BuildBus\n(SSE Log Streamer)"]
        Runner{"Toolchain Mode"}
        Mock["Mock Runners\n(Instant Simulation)"]
        Real["Real Toolchain Runner\n(spawn shell:false)"]
    end

    subgraph HostTools["Host PC Xilinx CLI & Target Hardware"]
        Vivado["vivado -mode batch\n-> .bit + .xsa"]
        Vitis["xsct vitis_build.tcl + bootgen\n-> .elf + BOOT.BIN"]
        Target["EBAZ4205 (XC7Z010-CLG400)\nJTAG / SD / Ethernet SSH"]
    end

    UI_Graph & UI_Pins --> API
    API --> DB
    API --> Codegen
    Codegen --> UI_Code
    API --> Runner
    Runner -->|mock| Mock --> Bus
    Runner -->|real| Real --> Vivado --> Vitis --> Target
    Real --> Bus --> UI_Term
```

### Architecture Flow
1. **Schematic & Constraints Persistence**: Canvas graphs (`nodesJson`, `edgesJson`), pin assignments (`pin_mappings`), and target parameters are stored in SQLite (`data/zynqflow.db`) via Drizzle ORM.
2. **Deterministic Hardware/Software Codegen**: Every graph or pin update regenerates `rtl/*.v`, `design_1.tcl`, `ebaz4205.xdc`, `src/<project>.c`, `vitis_build.tcl`, `flash_jtag.tcl`, and `Makefile`.
3. **Real CLI Dispatch (`shell: false`)**: When `toolchainMode` is set to `real`, the backend exports the workspace into `data/artifacts/<projectId>/`, spawns local `vivado`, `xsct`, `bootgen`, or `scp`/`ssh`, and streams stdout/stderr in real time through `buildBus` over Server-Sent Events (`/api/builds/:id/stream`).

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript, Fluent UI 9 (`@fluentui/react-components`, `@fluentui/react-icons`), Tailwind CSS v4, React Router v7, Lucide React |
| **Backend** | Node.js 20+, Express 4, `tsx`, Server-Sent Events (SSE), `child_process.spawn` (`shell: false`) |
| **Database & ORM** | SQLite (`better-sqlite3`, WAL mode), Drizzle ORM + Drizzle Kit |
| **Build & Bundling** | Vite 8, `@tailwindcss/vite`, TypeScript compiler (`tsc --noEmit`) |
| **FPGA / Embedded Target** | Xilinx Vivado (`design_1.tcl` + Verilog-2001), Vitis / XSCT (`vitis_build.tcl`), Bootgen (`BOOT.BIN`), FreeRTOS v10.4.3 (`ps7_cortexa9_0`), `arm-none-eabi-gcc` |

---

## How to Build

### Prerequisites
- **Node.js v20+** and **npm**
- Native C++ build tools (`build-essential` + `python3` on Linux; Visual Studio C++ Build Tools on Windows) if `better-sqlite3` needs local native compilation
- **Xilinx Vivado & Vitis** (required only for **Real Local CLI** mode; **Mock Runner** works out of the box without Xilinx tools)

### 1. One-Command Full Install & Vivado/Vitis Auto-Discovery

The installer script installs all npm dependencies, compiles/verifies native SQLite bindings, initializes `data/zynqflow.db`, scans your machine for `vivado`, `xsct`, `vitis`, `bootgen`, `arm-none-eabi-gcc`, and `ssh` (across `PATH`, `XILINX_VIVADO`, `XILINX_VITIS`, classic `<root>/<Product>/<ver>/bin`, and unified AMD `<root>/<ver>/<Product>/bin` layouts), writes discovered paths to `.env`, and verifies `npm run lint` + `npm run build`.

**Linux / macOS / WSL2:**
```bash
git clone <your-repo-url>
cd zynqflow-studio
npm run setup
# or: bash scripts/install.sh
```

**Windows (PowerShell):**
```powershell
git clone <your-repo-url>
cd zynqflow-studio
npm run setup:win
# or: powershell -ExecutionPolicy Bypass -File scripts/install.ps1
```

### 2. Run the Application

**Development mode (Express API + Vite middleware on port 3000):**
```bash
npm run dev
```

**Production build & server:**
```bash
npm run build
npm run start
```

Open **`http://localhost:3000`** in your browser.

---

## How to Deploy

### A. Flashing Firmware & Bitstream to EBAZ4205 Hardware

1. **Verify Host Toolchain Detection**
   Open any project -> go to the **Target & Flash Settings** tab -> inspect **Host PC Toolchain Detection** (click **Rescan** if you sourced `settings64.sh` after booting). Confirm `vivado` and `xsct` show detected versions instead of `Missing`.
2. **Enable Real Local CLI**
   Toggle **Vivado / Vitis Execution Mode** to **Real Local CLI** and click **Save Target Settings**.
3. **Synthesize PL Bitstream (`Vivado`)**
   Click **Vivado Bitstream** in the canvas toolbar. Vivado runs `design_1.tcl` + `rtl/*.v` + `ebaz4205.xdc` in batch mode and outputs:
   - `data/artifacts/<projectId>/build/<project>.bit`
   - `data/artifacts/<projectId>/build/<project>.xsa`
4. **Compile PS Firmware (`Vitis XSCT` + `Bootgen`)**
   Click **Build (C/C++ SDK)** in the top bar. `xsct vitis_build.tcl` builds the FreeRTOS BSP + `build/ebaz_freertos.elf` (and `bootgen` creates `build/BOOT.BIN` if FSBL is present).
5. **Deploy to Target EBAZ4205**
   Choose your target transport:
   - **JTAG (`xsct flash_jtag.tcl`)** — Click **Flash via SSH/UART** or **Deploy & Run (FreeRTOS)** with your Xilinx Platform Cable / JTAG connected; programs the PL bitstream and loads `ebaz_freertos.elf` directly into Cortex-A9 Core 0.
   - **MicroSD Card (`BOOT.BIN`)** — Copy `data/artifacts/<projectId>/build/BOOT.BIN` onto a FAT32 SD card and set EBAZ4205 boot jumpers (`R2577` / `R2584`) to SD boot.
   - **Ethernet SSH (`fpga_manager`)** — Configure **EBAZ4205 SSH IP / Host** in **Target & Flash Settings** to upload `.bit` via `scp` and load `/sys/class/fpga_manager/fpga0/firmware` on Linux-hosted EBAZ4205 targets.

### B. Deploying the ZynqFlow Studio Web Server

```bash
npm ci --omit=dev
npm run build
NODE_ENV=production PORT=3000 npm run start
```

> **Note:** Local hardware compilation (`Real Local CLI`) requires the server to run on the workstation physically connected to Xilinx Vivado/Vitis and your EBAZ4205 JTAG/UART interfaces.
