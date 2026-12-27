import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { getArtifactsBaseDir, serverLog } from '../logger';
import { getLocalToolchainStatus } from './realToolchainRunner';
import { getNodeDomain } from '../../src/shared/blockTemplates';
import type {
  DebugBlockHealth,
  DebugBlockSymbol,
  DebugControlAction,
  DebugControlResponse,
  DebugDiagnoseResponse,
  DebugFlightRecorderSnapshot,
  DebugProbeResponse,
  DebugResolvedLocation,
  DebugSymbolsResponse,
  DecodedRegister,
  DecodedRegisterField,
  IlaCaptureResponse,
  IlaInfoResponse,
  IlaProbeDescriptor,
  IlaSignalTrace,
  ProjectRecord,
  SchematicNode,
} from '../../src/shared/types';

// In-memory per-project hardware breakpoints (Cortex-A9 supports max 4 reliable HW breakpoints)
const projectBreakpoints = new Map<number, Set<string>>();
const MAX_HW_BREAKPOINTS = 4;

const FLIGHT_RECORDER_MAGIC = 0x5a465243; // "ZFRC"

const STAGE_DEFS: Array<{ code: number; label: string }> = [
  { code: 0x10, label: 'BOOT' },
  { code: 0x20, label: 'MMU_CMA_OK' },
  { code: 0x30, label: 'PL_INIT' },
  { code: 0x40, label: 'PS_INIT' },
  { code: 0x41, label: 'LWIP_TCPIP' },
  { code: 0x42, label: 'XEMAC_ADD' },
  { code: 0x43, label: 'NET_READY' },
  { code: 0x44, label: 'TCP_LISTEN' },
  { code: 0x50, label: 'TASK_CREATED' },
  { code: 0x60, label: 'SCHEDULER' },
  { code: 0x70, label: 'IRQ_ENABLED' },
  { code: 0x80, label: 'LOOP_ACTIVE' },
];

function sanitizeProjName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, '_');
}

function parseHexAddr(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const cleaned = String(raw).trim();
  if (!/^0x[0-9a-fA-F]{1,8}$/.test(cleaned)) return null;
  const val = parseInt(cleaned, 16) >>> 0;
  return Number.isFinite(val) ? val : null;
}

function formatHex32(val: number): string {
  return `0x${(val >>> 0).toString(16).padStart(8, '0').toUpperCase()}`;
}

function sanitizeSafeSymbol(sym: string): string | null {
  const cleaned = sym.trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,80}$/.test(cleaned)) return null;
  return cleaned;
}

function sanitizeJtagUrl(raw?: string): { xsctUrl: string; hwHostPort: string; isLoopback: boolean; isAuto: boolean } {
  const val = (raw || 'tcp:127.0.0.1:3121').trim();
  if (!val || /^(auto|local)$/i.test(val)) {
    return { xsctUrl: 'auto', hwHostPort: 'auto', isLoopback: true, isAuto: true };
  }
  const stripped = val.replace(/^tcp:\/\//i, '').replace(/^tcp:/i, '');
  if (!/^[a-zA-Z0-9._-]+(?::\d{1,5})?$/.test(stripped)) {
    return { xsctUrl: 'tcp:127.0.0.1:3121', hwHostPort: '127.0.0.1:3121', isLoopback: true, isAuto: false };
  }
  const withPort = stripped.includes(':') ? stripped : `${stripped}:3121`;
  const host = withPort.split(':')[0].toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost';
  return { xsctUrl: `tcp:${withPort}`, hwHostPort: withPort, isLoopback, isAuto: false };
}

function buildSafeXsctConnectTcl(jtagServer?: string): string {
  const t = sanitizeJtagUrl(jtagServer);
  if (t.isAuto) {
    return `if {[catch {connect -url tcp:127.0.0.1:3121}]} {
    if {[catch {exec hw_server -d -s tcp::3121 -e "set gdb-server-port 3122" -e "set auto-open-ports 0"}]} {
        catch {exec hw_server -d -s tcp::3121}
    }
    after 800
    if {[catch {connect -url tcp:127.0.0.1:3121}]} { connect }
}`;
  }
  if (t.isLoopback) {
    return `if {[catch {connect -url ${t.xsctUrl}} conn_err]} {
    puts "DBG: Launching local hw_server on ${t.xsctUrl} (GDB port 3122 avoids Studio port 3000)..."
    if {[catch {exec hw_server -d -s tcp::${t.hwHostPort.split(':')[1] || '3121'} -e "set gdb-server-port 3122" -e "set auto-open-ports 0"}]} {
        catch {exec hw_server -d -s tcp::${t.hwHostPort.split(':')[1] || '3121'}}
    }
    after 800
    if {[catch {connect -url ${t.xsctUrl}}]} { connect }
}`;
  }
  return `connect -url ${t.xsctUrl}`;
}

function appendDebugTrace(projectId: number, category: string, lines: string[]): void {
  try {
    const buildDir = path.join(getArtifactsBaseDir(), String(projectId), 'build');
    fs.mkdirSync(buildDir, { recursive: true });
    const traceFile = path.join(buildDir, 'debug_trace.log');
    const ts = new Date().toISOString();
    const block = `\n=== [${ts}] ${category} ===\n${lines.join('\n')}\n`;
    fs.appendFileSync(traceFile, block, 'utf8');
  } catch {
    // non-fatal trace logging
  }
}

function findCompanionTool(armGccPath: string | null, toolName: 'nm' | 'addr2line'): string | null {
  if (!armGccPath) return null;
  const dir = path.dirname(armGccPath);
  const ext = process.platform === 'win32' ? '.exe' : '';
  const candidate = path.join(dir, `arm-none-eabi-${toolName}${ext}`);
  return fs.existsSync(candidate) ? candidate : null;
}

function runCommandBuffered(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs = 25000
): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const isWinBat = process.platform === 'win32' && /\.(bat|cmd)$/i.test(bin);
    const cmd = isWinBat ? (process.env.ComSpec || 'cmd.exe') : bin;
    const finalArgs = isWinBat ? ['/d', '/s', '/c', bin, ...args] : args;

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr, timedOut });
    };

    let child;
    try {
      child = spawn(cmd, finalArgs, {
        cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      stderr = (err as Error).message;
      finish(-1);
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore kill errors
      }
      finish(-2);
    }, timeoutMs);

    child.stdout?.on('data', (d: Buffer) => {
      if (stdout.length < 512 * 1024) stdout += d.toString('utf8');
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < 256 * 1024) stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      stderr += `\n${err.message}`;
      finish(-1);
    });
    child.on('close', (code) => finish(code ?? -1));
  });
}

async function runXsctScript(
  projectId: number,
  tag: string,
  tclContent: string,
  timeoutMs = 30000
): Promise<{ ok: boolean; lines: string[]; raw: string; error?: string }> {
  const status = getLocalToolchainStatus();
  if (!status.tools.xsct.available || !status.tools.xsct.path) {
    return {
      ok: false,
      lines: [],
      raw: '',
      error: 'Xilinx XSCT CLI not found on this host. Verify XSCT_BIN in Target Settings.',
    };
  }
  const artifactDir = path.join(getArtifactsBaseDir(), String(projectId));
  const tmpDir = path.join(artifactDir, '_dbg_tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  const scriptPath = path.join(tmpDir, `${tag}_${Date.now()}.tcl`);
  fs.writeFileSync(scriptPath, tclContent, 'utf8');

  const start = Date.now();
  const res = await runCommandBuffered(status.tools.xsct.path, [scriptPath], artifactDir, timeoutMs);
  try {
    fs.unlinkSync(scriptPath);
  } catch {
    // ignore cleanup errors
  }
  const raw = `${res.stdout}\n${res.stderr}`.trim();
  const lines = raw.split(/\r?\n/).filter((l) => l.length > 0);
  appendDebugTrace(projectId, `XSCT:${tag} (${Date.now() - start}ms, exit=${res.exitCode}, timeout=${res.timedOut})`, lines);
  serverLog(res.exitCode === 0 ? 'INFO' : 'WARN', 'DEBUG_XSCT', `${tag} exited ${res.exitCode}`, {
    projectId,
    durationMs: Date.now() - start,
    timedOut: res.timedOut,
  });

  if (res.timedOut) {
    return { ok: false, lines, raw, error: `XSCT ${tag} timed out after ${Math.round(timeoutMs / 1000)}s.` };
  }
  if (res.exitCode !== 0 && !lines.some((l) => l.startsWith('ZDBG_'))) {
    return {
      ok: false,
      lines,
      raw,
      error: `XSCT ${tag} failed (exit ${res.exitCode}): ${lines.slice(-3).join(' | ') || 'no output'}`,
    };
  }
  return { ok: true, lines, raw };
}

function stageCodeToLabel(code: number): string {
  const exact = STAGE_DEFS.find((s) => s.code === code);
  if (exact) return exact.label;
  if (code === 0xe1) return 'DATA_ABORT';
  if (code === 0xe2) return 'PREFETCH_ABORT';
  if (code === 0xe3) return 'UNDEF_INSTR';
  if (code === 0xe4) return 'LWIP_ERROR';
  if (code === 0) return 'NOT_STARTED';
  return `STAGE_0x${code.toString(16).toUpperCase()}`;
}

function buildBreadcrumbs(stageCode: number, lastErr: number): DebugFlightRecorderSnapshot['breadcrumbs'] {
  const isFault = stageCode >= 0xe0;
  return STAGE_DEFS.map((s) => {
    let status: 'done' | 'active' | 'err' | 'pending' = 'pending';
    if (stageCode === 0) status = 'pending';
    else if (isFault) {
      if (stageCode === 0xe4 && s.code <= 0x42) status = 'done';
      else if (stageCode === 0xe4 && s.code === 0x43) status = 'err';
      else status = 'pending';
    } else if (stageCode > s.code) status = 'done';
    else if (stageCode === s.code) status = lastErr ? 'err' : 'active';
    return { code: s.code, label: s.label, status };
  });
}

function decodeAxiDmaS2mm(baseAddr: number, ctrl: number, sr: number, curLen: number): DecodedRegister[] {
  const halted = (sr & 0x1) !== 0;
  const idle = (sr & 0x2) !== 0;
  const sgIncl = (sr & 0x8) !== 0;
  const dmaIntErr = (sr & 0x10) !== 0;
  const dmaSlvErr = (sr & 0x20) !== 0;
  const dmaDecErr = (sr & 0x40) !== 0;
  const iocIrq = (sr & 0x1000) !== 0;
  const errIrq = (sr & 0x4000) !== 0;
  const runStop = (ctrl & 0x1) !== 0;

  return [
    {
      name: 'AXI_DMA S2MM_DMACR',
      address: formatHex32(baseAddr + 0x30),
      rawHex: formatHex32(ctrl),
      fields: [
        { label: 'Run/Stop (RS)', value: runStop ? 'RUN' : 'STOP', tone: runStop ? 'ok' : 'warn' },
        { label: 'Reset', value: (ctrl & 0x4) !== 0 ? 'RESETTING' : 'Normal', tone: (ctrl & 0x4) !== 0 ? 'warn' : 'neutral' },
        { label: 'IOC_IrqEn', value: (ctrl & 0x1000) !== 0 ? 'Enabled' : 'Disabled', tone: (ctrl & 0x1000) !== 0 ? 'ok' : 'neutral' },
      ],
    },
    {
      name: 'AXI_DMA S2MM_DMASR',
      address: formatHex32(baseAddr + 0x34),
      rawHex: formatHex32(sr),
      fields: [
        { label: 'State', value: halted ? 'HALTED' : idle ? 'IDLE' : 'BUSY', tone: halted ? 'warn' : 'ok' },
        { label: 'SG Mode', value: sgIncl ? 'Scatter-Gather' : 'Direct', tone: 'neutral' },
        { label: 'IOC_Irq', value: iocIrq ? 'ASSERTED' : '0', tone: iocIrq ? 'ok' : 'neutral' },
        {
          label: 'Errors',
          value: dmaIntErr || dmaSlvErr || dmaDecErr || errIrq
            ? [dmaIntErr && 'IntErr', dmaSlvErr && 'SlvErr', dmaDecErr && 'DecErr', errIrq && 'ErrIrq'].filter(Boolean).join(', ')
            : 'None',
          tone: dmaIntErr || dmaSlvErr || dmaDecErr || errIrq ? 'err' : 'ok',
        },
      ],
    },
    {
      name: 'AXI_DMA S2MM_LENGTH',
      address: formatHex32(baseAddr + 0x58),
      rawHex: formatHex32(curLen),
      fields: [{ label: 'Transfer Bytes', value: `${curLen} B`, tone: curLen > 0 ? 'ok' : 'neutral' }],
    },
  ];
}

function decodeUart1Regs(ctrl: number, mode: number, baudGen: number, sts: number, baudDiv: number): DecodedRegister[] {
  const txEn = (ctrl & 0x10) !== 0 && (ctrl & 0x20) === 0;
  const rxEn = (ctrl & 0x04) !== 0 && (ctrl & 0x08) === 0;
  const txFull = (sts & 0x10) !== 0;
  const txEmpty = (sts & 0x08) !== 0;
  const rxEmpty = (sts & 0x02) !== 0;
  const bdiv = (baudDiv & 0xff) + 1;
  const estBaud = baudGen > 0 && bdiv > 0 ? Math.round(100_000_000 / (baudGen * bdiv)) : 0;

  return [
    {
      name: 'PS7 UART1 CR (0xE0001000)',
      address: '0xE0001000',
      rawHex: formatHex32(ctrl),
      fields: [
        { label: 'TX Enabled', value: txEn ? 'YES' : 'NO', tone: txEn ? 'ok' : 'err' },
        { label: 'RX Enabled', value: rxEn ? 'YES' : 'NO', tone: rxEn ? 'ok' : 'warn' },
      ],
    },
    {
      name: 'PS7 UART1 SR / Baud',
      address: '0xE000102C',
      rawHex: formatHex32(sts),
      fields: [
        { label: 'TX FIFO', value: txFull ? 'FULL' : txEmpty ? 'EMPTY' : 'DATA', tone: txFull ? 'err' : 'ok' },
        { label: 'RX FIFO', value: rxEmpty ? 'EMPTY' : 'DATA', tone: 'neutral' },
        { label: 'Est. Baud (100MHz ref)', value: estBaud > 0 ? `${estBaud} bps` : 'n/a (uninit)', tone: Math.abs(estBaud - 115200) < 5000 ? 'ok' : 'warn' },
        { label: 'MR Mode', value: formatHex32(mode), tone: 'neutral' },
      ],
    },
  ];
}

function decodeEnet0Regs(netCtrl: number, netCfg: number, netSr: number): DecodedRegister[] {
  const rxEn = (netCtrl & 0x4) !== 0;
  const txEn = (netCtrl & 0x8) !== 0;
  const mdioEn = (netCtrl & 0x10) !== 0;
  const mdioIdle = (netSr & 0x4) !== 0;
  const speed100 = (netCfg & 0x1) !== 0;
  const fullDup = (netCfg & 0x2) !== 0;

  return [
    {
      name: 'PS7 ENET0 NWCTRL',
      address: '0xE000B000',
      rawHex: formatHex32(netCtrl),
      fields: [
        { label: 'TX / RX', value: `TX=${txEn ? 'ON' : 'OFF'} · RX=${rxEn ? 'ON' : 'OFF'}`, tone: txEn && rxEn ? 'ok' : 'warn' },
        { label: 'MDIO Port', value: mdioEn ? 'ENABLED' : 'DISABLED', tone: mdioEn ? 'ok' : 'err' },
      ],
    },
    {
      name: 'PS7 ENET0 NWCFG / NWSR',
      address: '0xE000B004',
      rawHex: formatHex32(netCfg),
      fields: [
        { label: 'Link Config', value: `${speed100 ? '100Mbps' : '10Mbps'} ${fullDup ? 'Full-Duplex' : 'Half-Duplex'}`, tone: 'neutral' },
        { label: 'MDIO Idle', value: mdioIdle ? 'IDLE' : 'BUSY', tone: mdioIdle ? 'ok' : 'warn' },
        { label: 'NWSR', value: formatHex32(netSr), tone: 'neutral' },
      ],
    },
  ];
}

function decodeSlcrRegs(
  mio24: number,
  mio25: number,
  uartClk: number,
  gem0Clk: number,
  fpga0Clk: number,
  lvlShftr: number,
  fpgaRst: number
): DecodedRegister[] {
  const mio24L3 = (mio24 >>> 5) & 0x7;
  const mio24Tri = (mio24 & 0x1) !== 0;
  const mio24Ok = mio24L3 === 0x7 && !mio24Tri;

  const mio25L3 = (mio25 >>> 5) & 0x7;
  const mio25Tri = (mio25 & 0x1) !== 0;
  const mio25Ok = mio25L3 === 0x7;

  const uart1ClkOn = (uartClk & 0x2) !== 0;
  const gem0ClkOn = (gem0Clk & 0x1) !== 0;
  const gem0SrcEmio = ((gem0Clk >>> 6) & 0x1) !== 0;
  const fclk0Div0 = (fpga0Clk >>> 8) & 0x3f;
  const fclk0Div1 = (fpga0Clk >>> 20) & 0x3f;
  const psPlShifterOn = (lvlShftr & 0xf) !== 0;
  const fpga0ResetHeld = (fpgaRst & 0x1) !== 0;

  return [
    {
      name: 'SLCR MIO24 (UART1 TX) / MIO25 (UART1 RX)',
      address: '0xF8000760',
      rawHex: `${formatHex32(mio24)} / ${formatHex32(mio25)}`,
      fields: [
        {
          label: 'MIO24 TX Mux',
          value: mio24Ok ? 'UART1 OUT (L3=7, TRI=0)' : `L3=${mio24L3}, TRI=${mio24Tri ? 1 : 0}`,
          tone: mio24Ok ? 'ok' : 'err',
        },
        {
          label: 'MIO25 RX Mux',
          value: mio25Ok ? `UART1 IN (L3=7, TRI=${mio25Tri ? 1 : 0})` : `L3=${mio25L3}, TRI=${mio25Tri ? 1 : 0}`,
          tone: mio25Ok ? 'ok' : 'err',
        },
      ],
    },
    {
      name: 'SLCR Clocks & PL Bridge',
      address: '0xF8000154',
      rawHex: `UART=${formatHex32(uartClk)} GEM0=${formatHex32(gem0Clk)}`,
      fields: [
        { label: 'UART1 CLK', value: uart1ClkOn ? 'ON' : 'OFF', tone: uart1ClkOn ? 'ok' : 'err' },
        {
          label: 'GEM0 CLK',
          value: `${gem0ClkOn ? 'ON' : 'OFF'} (${gem0SrcEmio ? 'EMIO' : 'PLL'})`,
          tone: gem0ClkOn ? 'ok' : 'err',
        },
        { label: 'FPGA0 Div', value: `${fclk0Div0}/${fclk0Div1} (${formatHex32(fpga0Clk)})`, tone: 'neutral' },
        {
          label: 'LVL_SHFTR_EN',
          value: `${formatHex32(lvlShftr)} (${psPlShifterOn ? 'ON' : 'OFF'})`,
          tone: psPlShifterOn ? 'ok' : 'err',
        },
        {
          label: 'FPGA_RST_CTRL',
          value: `${formatHex32(fpgaRst)} (${fpga0ResetHeld ? 'IN RESET' : 'RELEASED'})`,
          tone: fpga0ResetHeld ? 'err' : 'ok',
        },
      ],
    },
  ];
}

function parseWordList(rawText: string): Array<{ address: string; hex: string; uint32: number }> {
  const out: Array<{ address: string; hex: string; uint32: number }> = [];
  for (const line of rawText.split(/\r?\n/)) {
    const m = /^\s*([0-9a-fA-F]{8}):\s*([0-9a-fA-F]{8})/.exec(line);
    if (m) {
      const val = parseInt(m[2], 16) >>> 0;
      out.push({
        address: `0x${m[1].toUpperCase()}`,
        hex: formatHex32(val),
        uint32: val,
      });
    }
  }
  return out;
}

function matchSymbolToNode(symbolName: string, nodes: SchematicNode[]): SchematicNode | null {
  const lower = symbolName.toLowerCase();
  for (const node of nodes) {
    const inst = node.instanceName.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
    if (inst && lower.includes(inst)) return node;
  }
  if (/(xemac|lwip|tcp|dhcp|netif|phy)/i.test(lower)) {
    return nodes.find((n) => n.type === 'ps_lwip' || n.type === 'emio_gmii') || null;
  }
  if (/(dma|xaxidma)/i.test(lower)) {
    return nodes.find((n) => n.type === 'dma_controller' || n.type === 'axi_vdma') || null;
  }
  if (/(adc)/i.test(lower)) {
    return nodes.find((n) => n.type === 'adc_capture') || null;
  }
  if (/(fft|cordic)/i.test(lower)) {
    return nodes.find((n) => n.type === 'fft_pl_ip' || n.type === 'fft_dsp') || null;
  }
  return null;
}

async function resolveAddressesWithAddr2line(
  elfPath: string,
  addrs: string[],
  nodes: SchematicNode[]
): Promise<DebugResolvedLocation[]> {
  const status = getLocalToolchainStatus();
  const addr2line = findCompanionTool(status.tools.armGcc.path, 'addr2line');
  const validAddrs = addrs.filter((a) => /^0x[0-9a-fA-F]{1,8}$/.test(a));
  if (validAddrs.length === 0) return [];
  if (!addr2line || !fs.existsSync(elfPath)) {
    return validAddrs.map((a) => ({ pcHex: a.toUpperCase(), functionName: 'unknown (no addr2line/ELF)' }));
  }

  const res = await runCommandBuffered(
    addr2line,
    ['-f', '-C', '-e', elfPath, ...validAddrs],
    path.dirname(elfPath),
    10000
  );
  const lines = res.stdout.split(/\r?\n/);
  const out: DebugResolvedLocation[] = [];
  for (let i = 0; i < validAddrs.length; i++) {
    const fnName = (lines[i * 2] || '??').trim();
    const locLine = (lines[i * 2 + 1] || '').trim();
    const locMatch = /^(.*):(\d+|\\?)(?:\s|$)/.exec(locLine);
    const file = locMatch && locMatch[1] !== '??' ? path.basename(locMatch[1]) : undefined;
    const lineNum = locMatch && /^\d+$/.test(locMatch[2]) ? Number(locMatch[2]) : undefined;
    const matched = matchSymbolToNode(fnName, nodes);
    out.push({
      pcHex: validAddrs[i].toUpperCase(),
      functionName: fnName,
      file,
      line: lineNum,
      matchedNodeId: matched?.id,
      matchedBlockLabel: matched?.label,
    });
  }
  return out;
}

async function readElfSymbolMap(elfPath: string): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const status = getLocalToolchainStatus();
  const nm = findCompanionTool(status.tools.armGcc.path, 'nm');
  if (!nm || !fs.existsSync(elfPath)) return map;
  const res = await runCommandBuffered(nm, ['-n', elfPath], path.dirname(elfPath), 10000);
  if (res.exitCode !== 0) return map;
  for (const line of res.stdout.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{8})\s+[tTbBdDrR]\s+(\S+)$/.exec(line.trim());
    if (m) {
      map.set(m[2], parseInt(m[1], 16) >>> 0);
    }
  }
  return map;
}

function getBreakpointsForProject(projectId: number): string[] {
  return Array.from(projectBreakpoints.get(projectId) || []);
}

export async function getDebugSymbols(
  projectId: number,
  project: ProjectRecord,
  nodes: SchematicNode[]
): Promise<DebugSymbolsResponse> {
  const breakpoints = getBreakpointsForProject(projectId);
  if (project.toolchainMode === 'mock') {
    const mockSyms: DebugBlockSymbol[] = [];
    let fakeAddr = 0x00102000;
    for (const n of nodes) {
      const safe = n.instanceName.replace(/[^a-zA-Z0-9_]/g, '_');
      mockSyms.push({
        nodeId: n.id,
        instanceName: n.instanceName,
        label: n.label,
        domain: getNodeDomain(n),
        symbolName: `${safe}_Init`,
        addressHex: formatHex32(fakeAddr),
        kind: 'init',
      });
      fakeAddr += 0x180;
    }
    mockSyms.push({
      nodeId: nodes[0]?.id || 'worker',
      instanceName: 'FreeRTOS',
      label: 'Worker Task',
      domain: 'ps',
      symbolName: 'vZynqFlow_WorkerTask',
      addressHex: '0x00101800',
      kind: 'task',
    });
    return { ok: true, mode: 'mock', elfPresent: true, symbols: mockSyms, breakpoints };
  }

  const elfPath = path.join(getArtifactsBaseDir(), String(projectId), 'build', 'ebaz_freertos.elf');
  if (!fs.existsSync(elfPath)) {
    return {
      ok: false,
      mode: 'real',
      elfPresent: false,
      symbols: [],
      breakpoints,
      error: 'build/ebaz_freertos.elf not found. Run Build (C/C++ SDK) first.',
    };
  }

  const nmMap = await readElfSymbolMap(elfPath);
  const symbols: DebugBlockSymbol[] = [];
  const pushIfPresent = (
    node: SchematicNode | null,
    symName: string,
    kind: DebugBlockSymbol['kind'],
    fallbackLabel: string
  ) => {
    const addr = nmMap.get(symName);
    if (addr === undefined) return;
    symbols.push({
      nodeId: node?.id || symName,
      instanceName: node?.instanceName || fallbackLabel,
      label: node?.label || fallbackLabel,
      domain: node ? getNodeDomain(node) : 'ps',
      symbolName: symName,
      addressHex: formatHex32(addr),
      kind,
    });
  };

  for (const n of nodes) {
    const safe = n.instanceName.replace(/[^a-zA-Z0-9_]/g, '_');
    pushIfPresent(n, `${safe}_Init`, 'init', n.label);
    pushIfPresent(n, `${safe}_Step`, 'step', n.label);
    pushIfPresent(n, `v${safe}_NetworkThread`, 'task', n.label);
    pushIfPresent(n, `v${safe}_TcpServerTask`, 'task', n.label);
  }
  pushIfPresent(null, 'vSetupHardware', 'init', 'Hardware Setup');
  pushIfPresent(null, 'vZynqFlow_WorkerTask', 'task', 'FreeRTOS WorkerTask');
  pushIfPresent(null, 'vPL_IRQ_F2P_Handler', 'irq', 'PL->PS IRQ Handler');

  return { ok: true, mode: 'real', elfPresent: true, symbols, breakpoints };
}

function buildMockDiagnose(project: ProjectRecord, nodes: SchematicNode[]): DebugDiagnoseResponse {
  const dmaNode = nodes.find((n) => n.type === 'dma_controller');
  const lwipNode = nodes.find((n) => n.type === 'ps_lwip');
  const emioNode = nodes.find((n) => n.type === 'emio_gmii');
  const cmaNode = nodes.find((n) => n.type === 'memory_cma');
  const dmaBase = dmaNode?.config?.baseAddress || '0x40400000';
  const cmaBase = cmaNode?.config?.baseAddress || '0x08000000';
  const blockHealth: Record<string, DebugBlockHealth> = {};
  for (const n of nodes) {
    blockHealth[n.id] = {
      nodeId: n.id,
      instanceName: n.instanceName,
      state: n.type === 'ps_lwip' && !emioNode ? 'fault' : 'ok',
      badge: n.type === 'ps_lwip' && !emioNode ? 'NO PHY' : 'OK',
      detail:
        n.type === 'ps_lwip' && !emioNode
          ? 'Missing emio_gmii block on schematic (simulated diagnosis).'
          : 'Healthy (Mock Runner preview)',
    };
  }
  const mockSamples = Array.from({ length: 128 }, (_, i) =>
    Math.round(Math.sin(i * 0.25) * 900 + Math.sin(i * 0.85) * 320)
  );
  return {
    ok: true,
    mode: 'mock',
    timestamp: new Date().toISOString(),
    cpuState: 'running',
    registers: { pc: '0x00102A44', lr: '0x00102A10', sp: '0x0014FF20', cpsr: '0x6000001F' },
    location: {
      pcHex: '0x00102A44',
      functionName: 'vZynqFlow_WorkerTask',
      file: `${sanitizeProjName(project.name)}.c`,
      line: 98,
      matchedNodeId: lwipNode?.id,
      matchedBlockLabel: lwipNode?.label,
    },
    backtrace: [
      { pcHex: '0x00102A44', functionName: 'vZynqFlow_WorkerTask', file: `${sanitizeProjName(project.name)}.c`, line: 98 },
      { pcHex: '0x00108110', functionName: 'vTaskStartScheduler', file: 'tasks.c', line: 2040 },
    ],
    diagnosisTitle: emioNode ? '[MOCK] Sistem Berjalan Normal' : '[MOCK] Blok EMIO_GMII Belum Terpasang',
    diagnosisSeverity: emioNode ? 'ok' : 'error',
    diagnosisSummary: emioNode
      ? 'Mode simulasi aktif: alur BOOT -> MMU -> PL -> PS -> Scheduler -> Loop berjalan baik. Pindahkan ke Real CLI Mode di Windows untuk membaca board EBAZ4205 asli via JTAG.'
      : 'Terdeteksi blok PS_lwIP_TCP_Stack ada tetapi blok EMIO_GMII belum ada di skematik.',
    recommendations: [
      'Gunakan Real CLI Mode di host Windows dengan Xilinx hw_server untuk pembacaan Cortex-A9 asli.',
      'Pastikan blok EMIO_GMII terpasang agar pin Ethernet IP101GA & MDIO W15/Y14 aktif.',
    ],
    flightRecorder: {
      present: true,
      magicValid: true,
      stageCode: 0x80,
      stageLabel: 'LOOP_ACTIVE',
      lastErr: 0,
      irqCount: 42,
      loopCount: 1280,
      cmaWord0: '0x01900244',
      cmaWord1: '0x01A20238',
      logText: `[MOCK] [BOOT] ${sanitizeProjName(project.name)}\n[MOCK] [DBG] MMU CMA non-cacheable OK\n[MOCK] [DBG] WorkerTask active, IRQ_F2P enabled`,
      breadcrumbs: buildBreadcrumbs(0x80, 0),
    },
    decodedRegs: [
      ...decodeAxiDmaS2mm(parseHexAddr(dmaBase) || 0x40400000, 0x00001001, 0x00001002, 4096),
      ...decodeUart1Regs(0x00000014, 0x00000020, 124, 0x0000000a, 6),
      ...decodeEnet0Regs(0x0000001c, 0x00000003, 0x00000004),
    ],
    cmaSamples: mockSamples,
    cmaBaseAddr: cmaBase,
    blockHealth,
    traceLog: ['[MOCK] Simulated JTAG Fault Doctor snapshot (no hardware probe invoked).'],
  };
}

export async function runDebugDiagnose(
  projectId: number,
  project: ProjectRecord,
  nodes: SchematicNode[]
): Promise<DebugDiagnoseResponse> {
  if (project.toolchainMode === 'mock') {
    return buildMockDiagnose(project, nodes);
  }

  const artifactDir = path.join(getArtifactsBaseDir(), String(projectId));
  const elfPath = path.join(artifactDir, 'build', 'ebaz_freertos.elf');
  const dmaNode = nodes.find((n) => n.type === 'dma_controller' || n.type === 'axi_vdma');
  const cmaNode = nodes.find((n) => n.type === 'memory_cma' || n.type === 'ps_framebuf');
  const lwipNode = nodes.find((n) => n.type === 'ps_lwip');
  const emioNode = nodes.find((n) => n.type === 'emio_gmii');
  const dmaBase = parseHexAddr(dmaNode?.config?.baseAddress) ?? 0x40400000;
  const cmaBase = parseHexAddr(cmaNode?.config?.baseAddress) ?? 0x08000000;

  const nmMap = await readElfSymbolMap(elfPath);
  const zfrcAddr = nmMap.get('g_zynq_flight_rec') ?? 0;
  const irqVarAddr = nmMap.get('ulIrqCount') ?? 0;

  const tcl = `
${buildSafeXsctConnectTcl(project.jtagServer)}
puts "ZDBG_TARGETS_START"
puts [targets]
puts "ZDBG_TARGETS_END"

if {[catch {targets -set -nocase -filter {name =~ "*ARM*Cortex-A9*#0"}}]} {
    targets -set -nocase -filter {name =~ "*ARM*#0"}
}

set was_running 1
if {[catch {set st [state]}]} { set st "unknown" }
puts "ZDBG_STATE_BEFORE:$st"
if {[string match -nocase "*Stopped*" $st] || [string match -nocase "*Halted*" $st]} {
    set was_running 0
}
if {$was_running} {
    catch {stop}
    after 80
}

puts "ZDBG_REGS_START"
catch {puts "pc=[rrd pc]"}
catch {puts "lr=[rrd lr]"}
catch {puts "sp=[rrd sp]"}
catch {puts "cpsr=[rrd cpsr]"}
puts "ZDBG_REGS_END"

puts "ZDBG_BT_START"
catch {puts [bt]}
puts "ZDBG_BT_END"

puts "ZDBG_DMA_START"
if {[catch {puts [mrd ${formatHex32(dmaBase + 0x30)} 1]} err]} { puts "DMA_ERR:${formatHex32(dmaBase + 0x30)}: $err" }
if {[catch {puts [mrd ${formatHex32(dmaBase + 0x34)} 1]} err]} { puts "DMA_ERR:${formatHex32(dmaBase + 0x34)}: $err" }
if {[catch {puts [mrd ${formatHex32(dmaBase + 0x58)} 1]} err]} { puts "DMA_ERR:${formatHex32(dmaBase + 0x58)}: $err" }
puts "ZDBG_DMA_END"

puts "ZDBG_UART_START"
catch {puts [mrd 0xE0001000 1]}
catch {puts [mrd 0xE0001004 1]}
catch {puts [mrd 0xE0001018 1]}
catch {puts [mrd 0xE000102C 1]}
catch {puts [mrd 0xE0001034 1]}
puts "ZDBG_UART_END"

puts "ZDBG_ENET_START"
catch {puts [mrd 0xE000B000 1]}
catch {puts [mrd 0xE000B004 1]}
catch {puts [mrd 0xE000B008 1]}
puts "ZDBG_ENET_END"

puts "ZDBG_SLCR_START"
catch {puts [mrd 0xF8000760 1]}
catch {puts [mrd 0xF8000764 1]}
catch {puts [mrd 0xF8000154 1]}
catch {puts [mrd 0xF8000140 1]}
catch {puts [mrd 0xF8000170 1]}
catch {puts [mrd 0xF8000900 1]}
catch {puts [mrd 0xF8000240 1]}
puts "ZDBG_SLCR_END"

puts "ZDBG_CMA_START"
catch {puts [mrd ${formatHex32(cmaBase)} 64]}
puts "ZDBG_CMA_END"

${irqVarAddr > 0 ? `puts "ZDBG_IRQ_START"\ncatch {puts [mrd ${formatHex32(irqVarAddr)} 1]}\nputs "ZDBG_IRQ_END"` : ''}
${zfrcAddr > 0 ? `puts "ZDBG_ZFRC_HDR_START"\ncatch {puts [mrd ${formatHex32(zfrcAddr)} 12]}\nputs "ZDBG_ZFRC_HDR_END"\nputs "ZDBG_ZFRC_LOG_START"\ncatch {puts [mrd ${formatHex32(zfrcAddr + 48)} 128]}\nputs "ZDBG_ZFRC_LOG_END"` : ''}

if {$was_running} {
    catch {con}
}
catch {disconnect}
puts "ZDBG_DONE"
`;

  const xsctRes = await runXsctScript(projectId, 'diagnose', tcl, 30000);
  if (!xsctRes.ok) {
    return {
      ok: false,
      mode: 'real',
      timestamp: new Date().toISOString(),
      cpuState: 'disconnected',
      registers: {},
      location: null,
      backtrace: [],
      diagnosisTitle: 'Gagal Terhubung ke JTAG Probe (hw_server)',
      diagnosisSeverity: 'error',
      diagnosisSummary: xsctRes.error || 'Tidak dapat membaca Cortex-A9 melalui XSCT.',
      recommendations: [
        'Pastikan kabel USB JTAG EBAZ4205 terpasang dan board menyala.',
        'Periksa Target Settings -> Scan JTAG Probes.',
      ],
      flightRecorder: {
        present: false,
        magicValid: false,
        stageCode: 0,
        stageLabel: 'UNKNOWN',
        lastErr: 0,
        irqCount: 0,
        loopCount: 0,
        cmaWord0: '0x00000000',
        cmaWord1: '0x00000000',
        logText: '',
        breadcrumbs: buildBreadcrumbs(0, 0),
      },
      decodedRegs: [],
      cmaSamples: [],
      cmaBaseAddr: formatHex32(cmaBase),
      blockHealth: {},
      traceLog: xsctRes.lines,
      error: xsctRes.error,
    };
  }

  const extractSection = (name: string): string => {
    const start = xsctRes.lines.findIndex((l) => l.includes(`ZDBG_${name}_START`));
    const end = xsctRes.lines.findIndex((l) => l.includes(`ZDBG_${name}_END`));
    if (start === -1 || end === -1 || end <= start) return '';
    return xsctRes.lines.slice(start + 1, end).join('\n');
  };

  // Parse registers
  const registers: Record<string, string> = {};
  const regsText = extractSection('REGS');
  for (const regName of ['pc', 'lr', 'sp', 'cpsr']) {
    const m = new RegExp(`${regName}=.*?(0x?[0-9a-fA-F]{1,8}|[0-9a-fA-F]{8})`, 'i').exec(regsText);
    if (m) {
      const hex = m[1].startsWith('0x') ? m[1] : `0x${m[1]}`;
      registers[regName] = formatHex32(parseInt(hex, 16) >>> 0);
    }
  }

  const stateBefore = xsctRes.lines.find((l) => l.startsWith('ZDBG_STATE_BEFORE:')) || '';
  const cpuHaltedBefore = /stopped|halted/i.test(stateBefore);

  // Parse backtrace hex addresses
  const btRaw = extractSection('BT');
  const btAddrs: string[] = [];
  for (const line of btRaw.split(/\r?\n/)) {
    const m = /0x([0-9a-fA-F]{6,8})/.exec(line);
    if (m && btAddrs.length < 8) btAddrs.push(`0x${m[1]}`);
  }
  const resolvedList = await resolveAddressesWithAddr2line(
    elfPath,
    [...(registers.pc ? [registers.pc] : []), ...btAddrs],
    nodes
  );
  const location = registers.pc ? resolvedList[0] || null : null;
  const backtrace = registers.pc ? resolvedList.slice(1) : resolvedList;

  // Decode DMA, UART1, ENET0, SLCR
  const dmaSection = extractSection('DMA');
  const dmaWords = parseWordList(dmaSection);
  const dmaErrLines = dmaSection
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('DMA_ERR:'));
  const uartWords = parseWordList(extractSection('UART'));
  const enetWords = parseWordList(extractSection('ENET'));
  const slcrWords = parseWordList(extractSection('SLCR'));
  const cmaWords = parseWordList(extractSection('CMA'));
  const irqWords = parseWordList(extractSection('IRQ'));

  const decodedRegs: DecodedRegister[] = [];
  if (dmaWords.length >= 3) {
    decodedRegs.push(...decodeAxiDmaS2mm(dmaBase, dmaWords[0].uint32, dmaWords[1].uint32, dmaWords[2].uint32));
  } else if (dmaNode) {
    decodedRegs.push({
      name: `AXI_DMA (${formatHex32(dmaBase)}) — UNREACHABLE`,
      address: formatHex32(dmaBase + 0x30),
      rawHex: 'READ ERROR',
      fields: [
        {
          label: 'XSCT Error',
          value: dmaErrLines[0]?.replace(/^DMA_ERR:/, '').trim() || 'Empty response (bus error / PL clock off / XSA mismatch)',
          tone: 'err',
        },
      ],
    });
  }
  if (uartWords.length >= 5) {
    decodedRegs.push(
      ...decodeUart1Regs(uartWords[0].uint32, uartWords[1].uint32, uartWords[2].uint32, uartWords[3].uint32, uartWords[4].uint32)
    );
  }
  if (enetWords.length >= 3) {
    decodedRegs.push(...decodeEnet0Regs(enetWords[0].uint32, enetWords[1].uint32, enetWords[2].uint32));
  }
  if (slcrWords.length >= 7) {
    decodedRegs.push(
      ...decodeSlcrRegs(
        slcrWords[0].uint32,
        slcrWords[1].uint32,
        slcrWords[2].uint32,
        slcrWords[3].uint32,
        slcrWords[4].uint32,
        slcrWords[5].uint32,
        slcrWords[6].uint32
      )
    );
  }

  // Extract 16-bit signed/unsigned CMA waveform samples
  const cmaSamples: number[] = [];
  for (const w of cmaWords) {
    const lo = (w.uint32 & 0xffff) << 16 >> 16;
    const hi = (w.uint32 >>> 16) << 16 >> 16;
    cmaSamples.push(lo, hi);
  }

  // Parse Flight Recorder
  const zfrcHdr = parseWordList(extractSection('ZFRC_HDR'));
  const zfrcLogWords = parseWordList(extractSection('ZFRC_LOG'));
  let logText = '';
  if (zfrcHdr.length >= 12 && zfrcHdr[0].uint32 === FLIGHT_RECORDER_MAGIC) {
    const bytes: number[] = [];
    for (const w of zfrcLogWords) {
      bytes.push(w.uint32 & 0xff, (w.uint32 >>> 8) & 0xff, (w.uint32 >>> 16) & 0xff, (w.uint32 >>> 24) & 0xff);
    }
    const zeroIdx = bytes.indexOf(0);
    const slice = zeroIdx >= 0 ? bytes.slice(0, zeroIdx) : bytes;
    logText = Buffer.from(slice).toString('utf8').replace(/[^\x09\x0a\x0d\x20-\x7e]/g, '');
  }
  const magicValid = zfrcHdr.length >= 12 && zfrcHdr[0].uint32 === FLIGHT_RECORDER_MAGIC;
  const stageCode = magicValid ? zfrcHdr[2].uint32 : 0;
  const lastErr = magicValid ? zfrcHdr[3].uint32 : 0;
  const irqCount = magicValid ? zfrcHdr[4].uint32 : irqWords[0]?.uint32 ?? 0;
  const loopCount = magicValid ? zfrcHdr[5].uint32 : 0;

  const flightRecorder: DebugFlightRecorderSnapshot = {
    present: zfrcAddr > 0,
    magicValid,
    stageCode,
    stageLabel: stageCodeToLabel(stageCode),
    lastErr,
    irqCount,
    loopCount,
    cmaWord0: magicValid ? zfrcHdr[6].hex : cmaWords[0]?.hex || '0x00000000',
    cmaWord1: magicValid ? zfrcHdr[7].hex : cmaWords[1]?.hex || '0x00000000',
    logText,
    breadcrumbs: buildBreadcrumbs(stageCode, lastErr),
  };

  // Fault detection & human-readable diagnosis
  const cpsrVal = registers.cpsr ? parseInt(registers.cpsr, 16) : 0;
  const armMode = cpsrVal & 0x1f;
  const fnText = `${location?.functionName || ''} ${backtrace.map((b) => b.functionName).join(' ')}`;
  const isDataAbort = /DataAbort/i.test(fnText) || armMode === 0x17;
  const isPrefetchAbort = /PrefetchAbort/i.test(fnText);
  const isUndefAbort = /Undefined/i.test(fnText) || armMode === 0x1b;
  const isFault = isDataAbort || isPrefetchAbort || isUndefAbort || stageCode >= 0xe0 || lastErr === 1 || lastErr === 2;

  let diagnosisTitle = 'Cortex-A9 Aktif';
  let diagnosisSeverity: DebugDiagnoseResponse['diagnosisSeverity'] = 'ok';
  let diagnosisSummary = `CPU berhenti sementara di ${location?.functionName || registers.pc || 'unknown'} (${location?.file || ''}${location?.line ? `:${location.line}` : ''}).`;
  const recommendations: string[] = [];

  if (isDataAbort) {
    diagnosisTitle = 'FAULT: ARM Cortex-A9 Data Abort';
    diagnosisSeverity = 'error';
    diagnosisSummary = `CPU terkena Data Abort di ${location?.functionName || registers.pc}. Biasanya terjadi saat mengakses alamat AXI PL yang tidak ada di bitstream/.xsa atau clock PL mati.`;
    recommendations.push('Pastikan Bitstream (.bit), XSA, dan ELF sudah sinkron (gunakan Rebuild Bitstream Full jika ada perubahan PL).');
    recommendations.push('Cek alamat base AXI DMA / ADC IP pada tab AXI Address Map.');
  } else if (isPrefetchAbort || isUndefAbort) {
    diagnosisTitle = isPrefetchAbort ? 'FAULT: Prefetch Abort' : 'FAULT: Undefined Instruction';
    diagnosisSeverity = 'error';
    diagnosisSummary = `CPU mengalami exception di ${location?.functionName || registers.pc} (CPSR mode 0x${armMode.toString(16)}).`;
    recommendations.push('Rebuild C/C++ SDK agar linker & BSP selaras dengan XSA terbaru.');
  } else if (lwipNode && !emioNode) {
    diagnosisTitle = 'Perhatian: Blok EMIO_GMII Tidak Ada di Skematik';
    diagnosisSeverity = 'error';
    diagnosisSummary = 'PS_lwIP_TCP_Stack ada, tetapi blok EMIO_GMII belum dipasang sehingga pin PHY Ethernet IP101GA & MDIO W15/Y14 tidak terhubung.';
    recommendations.push('Tambahkan blok EMIO_GMII ke skematik, lalu Rebuild Bitstream (Full) dan Build C/C++ SDK.');
  } else if (magicValid && (stageCode === 0x42 || /calling xemac_add\(\)/i.test(logText)) && enetWords.length >= 1 && enetWords[0].uint32 === 0) {
    diagnosisTitle = 'MACET di Dalam xemac_add() — ENET0 Belum Terinisialisasi';
    diagnosisSeverity = 'error';
    diagnosisSummary = `Flight Recorder berhenti di stage XEMAC_ADD (0x42) dengan ENET0 NWCTRL=0x00000000 (TX/RX/MDIO OFF). ${dmaWords.length < 3 ? 'AXI DMA juga tidak merespons — indikasi kuat bitstream/XSA belum sinkron atau clock/reset PL belum aktif.' : 'Periksa blok EMIO_GMII, MDIO W15/Y14, dan autonegotiation PHY IP101GA.'}`;
    recommendations.push(
      'Cek fungsi tepat tempat CPU berhenti dengan: arm-none-eabi-addr2line -f -C -e build\\ebaz_freertos.elf ' +
        [registers.pc, ...btAddrs.slice(0, 3)].filter(Boolean).join(' ')
    );
    recommendations.push('Pastikan blok EMIO_GMII (MDIO W15/Y14) ada di skematik, lalu Rebuild Bitstream (Full) + Build C/C++ SDK agar .bit/.xsa/.elf sinkron.');
    if (dmaWords.length < 3) {
      recommendations.push(`AXI DMA (${formatHex32(dmaBase)}) gagal dibaca via JTAG${dmaErrLines[0] ? ` (${dmaErrLines[0].replace(/^DMA_ERR:/, '').trim()})` : ''} — cek LVL_SHFTR_EN (0xF8000900) dan FPGA_RST_CTRL (0xF8000240).`);
    }
  } else if (lastErr === 2) {
    diagnosisTitle = 'ERROR: xemac_add() Gagal Menginisialisasi ENET0';
    diagnosisSeverity = 'error';
    diagnosisSummary = 'Flight Recorder mencatat kegagalan pada xemac_add(). Periksa blok EMIO_GMII dan MDIO W15/Y14.';
    recommendations.push('Pastikan MDIO EMIO aktif dan bitstream terbaru sudah di-flash.');
  } else if (lastErr === 0x100) {
    diagnosisTitle = 'Ethernet PHY Link DOWN';
    diagnosisSeverity = 'warn';
    diagnosisSummary = 'ENET0 lwIP sudah jalan, tetapi kabel/link PHY IP101GA terdeteksi DOWN (TCP akan timeout).';
    recommendations.push('Cek kabel LAN, router/switch, dan lampu indikator RJ45 pada EBAZ4205.');
  } else if (magicValid && stageCode === 0x80) {
    diagnosisTitle = `FreeRTOS Berjalan Normal (irq=${irqCount}, loop=${loopCount})`;
    diagnosisSeverity = 'ok';
    diagnosisSummary = `Firmware mencapai LOOP_ACTIVE. ${uartWords[0] && (uartWords[0].uint32 & 0x10) === 0 ? 'Namun TX UART1 terdeteksi MATI!' : 'UART1 TX aktif.'}`;
  } else if (!magicValid && zfrcAddr > 0) {
    diagnosisTitle = 'Flight Recorder Belum Terisi';
    diagnosisSeverity = 'warn';
    diagnosisSummary = `Simbol g_zynq_flight_rec ditemukan di ${formatHex32(zfrcAddr)}, tapi magic belum cocok (0x${(zfrcHdr[0]?.uint32 || 0).toString(16)}). Kemungkinan firmware belum sampai ke main() atau stuck di fsbl/ps7_init/boot.`;
    recommendations.push('Pastikan UART1 MIO 24/25 aktif di XSA terbaru dan periksa backtrace PC di atas.');
  }

  if (uartWords.length >= 1 && (uartWords[0].uint32 & 0x10) === 0) {
    recommendations.push('Register PS7 UART1 TX sedang NONAKTIF — rebuild bitstream & XSA terbaru dengan UART1 MIO 24..25.');
  }
  if (slcrWords.length >= 7) {
    const mio24 = slcrWords[0].uint32;
    const mio25 = slcrWords[1].uint32;
    const uartClk = slcrWords[2].uint32;
    const gem0Clk = slcrWords[3].uint32;
    const lvlShftr = slcrWords[5].uint32;
    const fpgaRst = slcrWords[6].uint32;
    if (((mio24 >>> 5) & 0x7) !== 0x7 || (mio24 & 0x1) !== 0) {
      recommendations.push(`SLCR MIO24 (${formatHex32(mio24)}) BUKAN UART1 TX output — jalankan ps7_init.tcl dari XSA terbaru (Rebuild Full).`);
    }
    if (((mio25 >>> 5) & 0x7) !== 0x7) {
      recommendations.push(`SLCR MIO25 (${formatHex32(mio25)}) BUKAN UART1 RX — cek mapping MIO 24..25 di XSA.`);
    }
    if ((uartClk & 0x2) === 0) {
      recommendations.push(`SLCR UART_CLK_CTRL (${formatHex32(uartClk)}) menunjukkan clock UART1 OFF.`);
    }
    if ((gem0Clk & 0x1) === 0) {
      recommendations.push(`SLCR GEM0_CLK_CTRL (${formatHex32(gem0Clk)}) menunjukkan clock ENET0 OFF.`);
    }
    if ((lvlShftr & 0xf) === 0) {
      recommendations.push(`SLCR LVL_SHFTR_EN=${formatHex32(lvlShftr)} (OFF) — jembatan PS-PL mati sehingga akses AXI DMA gagal.`);
    }
    if ((fpgaRst & 0x1) !== 0) {
      recommendations.push(`SLCR FPGA_RST_CTRL=${formatHex32(fpgaRst)} — logika PL masih ditahan dalam kondisi RESET.`);
    }
  }
  if (dmaNode && dmaWords.length < 3 && stageCode !== 0x42) {
    recommendations.push(`AXI DMA (${formatHex32(dmaBase)}) tidak merespons via JTAG${dmaErrLines[0] ? `: ${dmaErrLines[0].replace(/^DMA_ERR:/, '').trim()}` : ''}. Pastikan bitstream & XSA sinkron.`);
  }

  // Per-block health overlay
  const blockHealth: Record<string, DebugBlockHealth> = {};
  for (const n of nodes) {
    let state: DebugBlockHealth['state'] = 'unknown';
    let badge = '';
    let detail = '';

    if (location?.matchedNodeId === n.id && isFault) {
      state = 'fault';
      badge = 'FAULT';
      detail = diagnosisTitle;
    } else if (n.type === 'ps_lwip') {
      if (!emioNode || lastErr === 2) {
        state = 'fault';
        badge = 'ETH ERR';
        detail = 'EMIO_GMII missing or xemac_add() failed';
      } else if (lastErr === 0x100) {
        state = 'wait';
        badge = 'LINK DN';
        detail = 'Ethernet link DOWN';
      } else if (stageCode >= 0x44) {
        state = 'ok';
        badge = 'TCP ON';
        detail = 'TCP server started';
      } else {
        state = 'wait';
        badge = stageCodeToLabel(stageCode);
        detail = 'Waiting network init';
      }
    } else if (n.type === 'dma_controller' || n.type === 'axi_vdma') {
      if (dmaWords.length < 3) {
        state = 'fault';
        badge = 'AXI ERR';
        detail = dmaErrLines[0]?.replace(/^DMA_ERR:/, '').trim() || `No response @ ${formatHex32(dmaBase)}`;
      } else {
        const sr = dmaWords[1]?.uint32 ?? 0;
        if ((sr & 0x70) !== 0) {
          state = 'fault';
          badge = 'DMA ERR';
          detail = `S2MM_DMASR=${formatHex32(sr)}`;
        } else if ((sr & 0x1) === 0) {
          state = 'ok';
          badge = 'DMA RUN';
          detail = `len=${dmaWords[2]?.uint32 ?? 0}B`;
        } else {
          state = 'wait';
          badge = 'HALTED';
          detail = `S2MM_DMASR=${formatHex32(sr)}`;
        }
      }
    } else if (n.type === 'memory_cma' || n.type === 'ps_framebuf') {
      const nonZero = cmaSamples.some((v) => v !== 0);
      state = nonZero ? 'ok' : 'wait';
      badge = nonZero ? 'DATA' : 'ZERO';
      detail = `cma[0]=${flightRecorder.cmaWord0}`;
    } else if (magicValid && stageCode === 0x80 && !isFault) {
      state = 'ok';
      badge = irqCount > 0 ? `IRQ ${irqCount}` : 'RUN';
      detail = 'FreeRTOS loop active';
    }

    blockHealth[n.id] = { nodeId: n.id, instanceName: n.instanceName, state, badge, detail };
  }

  return {
    ok: true,
    mode: 'real',
    timestamp: new Date().toISOString(),
    cpuState: isFault ? 'fault' : cpuHaltedBefore ? 'halted' : 'running',
    registers,
    location,
    backtrace,
    diagnosisTitle,
    diagnosisSeverity,
    diagnosisSummary,
    recommendations,
    flightRecorder,
    decodedRegs,
    cmaSamples,
    cmaBaseAddr: formatHex32(cmaBase),
    blockHealth,
    traceLog: xsctRes.lines,
  };
}

export async function runDebugProbe(
  projectId: number,
  project: ProjectRecord,
  nodes: SchematicNode[],
  options: { nodeId?: string; address?: string; wordCount?: number }
): Promise<DebugProbeResponse> {
  const targetNode = options.nodeId ? nodes.find((n) => n.id === options.nodeId) : undefined;
  const wordCount = Math.min(256, Math.max(4, Math.round(Number(options.wordCount) || 16)));
  const addrNum =
    parseHexAddr(options.address) ??
    parseHexAddr(targetNode?.config?.baseAddress) ??
    (targetNode?.type === 'ps_lwip' || targetNode?.type === 'emio_gmii' ? 0xe000b000 : 0x08000000);

  const label = targetNode?.label || `Memory @ ${formatHex32(addrNum)}`;
  const isDma = targetNode?.type === 'dma_controller' || targetNode?.type === 'axi_vdma';
  const isCma = targetNode?.type === 'memory_cma' || targetNode?.type === 'ps_framebuf';
  const isEnet = targetNode?.type === 'ps_lwip' || targetNode?.type === 'emio_gmii';
  const sampleRateMsps = Number(nodes.find((n) => n.type === 'adc_capture')?.config?.sampleRateMsps) || 50;

  if (project.toolchainMode === 'mock') {
    const rawWords = Array.from({ length: Math.min(wordCount, 32) }, (_, i) => {
      const val = isCma
        ? ((Math.round(Math.sin(i * 0.4) * 800) & 0xffff) | ((Math.round(Math.cos(i * 0.4) * 800) & 0xffff) << 16)) >>> 0
        : (0x00001000 + i * 4) >>> 0;
      return { address: formatHex32(addrNum + i * 4), hex: formatHex32(val), uint32: val };
    });
    const decodedRegs = isDma
      ? decodeAxiDmaS2mm(addrNum, 0x1001, 0x1002, 4096)
      : isEnet
      ? decodeEnet0Regs(0x1c, 0x03, 0x04)
      : [];
    return {
      ok: true,
      mode: 'mock',
      timestamp: new Date().toISOString(),
      nodeId: targetNode?.id || null,
      label,
      address: formatHex32(addrNum),
      decodedRegs,
      rawWords,
      cmaSamples: isCma
        ? Array.from({ length: 128 }, (_, i) => Math.round(Math.sin(i * 0.28) * 1000))
        : undefined,
      sampleRateMsps,
      traceLog: [`[MOCK] Probed ${label} @ ${formatHex32(addrNum)} (${wordCount} words)`],
    };
  }

  const readCount = isCma ? Math.min(256, Math.max(64, wordCount)) : isDma ? 24 : Math.min(64, wordCount);
  const tcl = `
${buildSafeXsctConnectTcl(project.jtagServer)}
if {[catch {targets -set -nocase -filter {name =~ "*ARM*Cortex-A9*#0"}}]} {
    targets -set -nocase -filter {name =~ "*ARM*#0"}
}
puts "ZDBG_PROBE_START"
catch {puts [mrd ${formatHex32(addrNum)} ${readCount}]}
puts "ZDBG_PROBE_END"
catch {disconnect}
`;
  const xsctRes = await runXsctScript(projectId, 'probe', tcl, 20000);
  if (!xsctRes.ok) {
    return {
      ok: false,
      mode: 'real',
      timestamp: new Date().toISOString(),
      nodeId: targetNode?.id || null,
      label,
      address: formatHex32(addrNum),
      decodedRegs: [],
      rawWords: [],
      traceLog: xsctRes.lines,
      error: xsctRes.error,
    };
  }

  const s = xsctRes.lines.findIndex((l) => l.includes('ZDBG_PROBE_START'));
  const e = xsctRes.lines.findIndex((l) => l.includes('ZDBG_PROBE_END'));
  const rawWords = s !== -1 && e > s ? parseWordList(xsctRes.lines.slice(s + 1, e).join('\n')) : [];
  const decodedRegs: DecodedRegister[] = [];
  if (isDma && rawWords.length >= 23) {
    decodedRegs.push(...decodeAxiDmaS2mm(addrNum, rawWords[12].uint32, rawWords[13].uint32, rawWords[22].uint32));
  } else if (isEnet && rawWords.length >= 3) {
    decodedRegs.push(...decodeEnet0Regs(rawWords[0].uint32, rawWords[1].uint32, rawWords[2].uint32));
  }
  const cmaSamples = isCma
    ? rawWords.flatMap((w) => [((w.uint32 & 0xffff) << 16) >> 16, ((w.uint32 >>> 16) << 16) >> 16])
    : undefined;

  return {
    ok: true,
    mode: 'real',
    timestamp: new Date().toISOString(),
    nodeId: targetNode?.id || null,
    label,
    address: formatHex32(addrNum),
    decodedRegs,
    rawWords: rawWords.slice(0, 64),
    cmaSamples,
    sampleRateMsps,
    traceLog: xsctRes.lines,
  };
}

export async function runDebugControl(
  projectId: number,
  project: ProjectRecord,
  nodes: SchematicNode[],
  action: DebugControlAction,
  payload: { symbol?: string; breakpoints?: string[] } = {}
): Promise<DebugControlResponse> {
  if (!projectBreakpoints.has(projectId)) {
    projectBreakpoints.set(projectId, new Set<string>());
  }
  const bpSet = projectBreakpoints.get(projectId)!;

  if (action === 'set_breakpoints') {
    bpSet.clear();
    for (const s of (payload.breakpoints || []).slice(0, MAX_HW_BREAKPOINTS)) {
      const safe = sanitizeSafeSymbol(s);
      if (safe) bpSet.add(safe);
    }
    return {
      ok: true,
      mode: project.toolchainMode,
      action,
      cpuState: 'running',
      location: null,
      breakpoints: Array.from(bpSet),
      message: `Breakpoints updated (${bpSet.size}/${MAX_HW_BREAKPOINTS}).`,
      traceLog: [`[BP] Active: ${Array.from(bpSet).join(', ') || '(none)'}`],
    };
  }
  if (action === 'clear_breakpoints') {
    bpSet.clear();
    return {
      ok: true,
      mode: project.toolchainMode,
      action,
      cpuState: 'running',
      location: null,
      breakpoints: [],
      message: 'All block breakpoints cleared.',
      traceLog: ['[BP] Cleared all breakpoints'],
    };
  }

  if (project.toolchainMode === 'mock') {
    const mockState = action === 'pause' || action === 'step_block' ? 'halted' : 'running';
    return {
      ok: true,
      mode: 'mock',
      action,
      cpuState: mockState,
      location:
        mockState === 'halted'
          ? {
              pcHex: '0x00102A44',
              functionName: payload.symbol || 'vZynqFlow_WorkerTask',
              file: `${sanitizeProjName(project.name)}.c`,
              line: 98,
              matchedNodeId: nodes[0]?.id,
              matchedBlockLabel: nodes[0]?.label,
            }
          : null,
      breakpoints: Array.from(bpSet),
      message: `[MOCK] Executed ${action}.`,
      traceLog: [`[MOCK] Debug control: ${action}`],
    };
  }

  const elfPath = path.join(getArtifactsBaseDir(), String(projectId), 'build', 'ebaz_freertos.elf');
  const nmMap = await readElfSymbolMap(elfPath);
  const bpAddrLines: string[] = [];
  for (const sym of Array.from(bpSet).slice(0, MAX_HW_BREAKPOINTS)) {
    const addr = nmMap.get(sym);
    if (addr !== undefined) bpAddrLines.push(`catch {bpadd -addr ${formatHex32(addr)}}`);
  }

  let bodyTcl = '';
  if (action === 'pause') {
    bodyTcl = `catch {stop}\nafter 100`;
  } else if (action === 'continue') {
    bodyTcl = `${bpAddrLines.join('\n')}\ncatch {con}\nafter 150`;
  } else if (action === 'reset_run') {
    bodyTcl = `catch {rst -processor}\nafter 120\n${fs.existsSync(elfPath) ? `catch {dow -force ./build/ebaz_freertos.elf}` : ''}\n${bpAddrLines.join('\n')}\ncatch {con}\nafter 150`;
  } else if (action === 'step_block') {
    const nextSym = payload.symbol ? sanitizeSafeSymbol(payload.symbol) : null;
    const nextAddr = nextSym ? nmMap.get(nextSym) : undefined;
    bodyTcl = nextAddr !== undefined
      ? `catch {bpadd -addr ${formatHex32(nextAddr)} -temporary}\ncatch {con}\nafter 600\ncatch {stop}`
      : `catch {stp}\nafter 100`;
  }

  const tcl = `
${buildSafeXsctConnectTcl(project.jtagServer)}
if {[catch {targets -set -nocase -filter {name =~ "*ARM*Cortex-A9*#0"}}]} {
    targets -set -nocase -filter {name =~ "*ARM*#0"}
}
${bodyTcl}
puts "ZDBG_STATE:[state]"
catch {puts "ZDBG_PC:[rrd pc]"}
catch {disconnect}
`;
  const xsctRes = await runXsctScript(projectId, `ctrl_${action}`, tcl, 25000);
  if (!xsctRes.ok) {
    return {
      ok: false,
      mode: 'real',
      action,
      cpuState: 'disconnected',
      location: null,
      breakpoints: Array.from(bpSet),
      message: xsctRes.error || `Control action ${action} failed.`,
      traceLog: xsctRes.lines,
      error: xsctRes.error,
    };
  }
  const stLine = xsctRes.lines.find((l) => l.startsWith('ZDBG_STATE:')) || '';
  const pcLine = xsctRes.lines.find((l) => l.startsWith('ZDBG_PC:')) || '';
  const pcMatch = /(0x[0-9a-fA-F]{1,8}|[0-9a-fA-F]{8})/.exec(pcLine.replace('ZDBG_PC:', ''));
  const pcHex = pcMatch ? formatHex32(parseInt(pcMatch[1].replace(/^0x/i, ''), 16) >>> 0) : null;
  const cpuState = /stopped|halted/i.test(stLine) ? 'halted' : 'running';
  const loc = pcHex ? (await resolveAddressesWithAddr2line(elfPath, [pcHex], nodes))[0] || null : null;

  return {
    ok: true,
    mode: 'real',
    action,
    cpuState,
    location: loc,
    breakpoints: Array.from(bpSet),
    message: `Executed ${action} (CPU ${cpuState}${loc ? ` @ ${loc.functionName}` : ''}).`,
    traceLog: xsctRes.lines,
  };
}

function parseLtxProbes(ltxPath: string): IlaProbeDescriptor[] {
  const probes: IlaProbeDescriptor[] = [];
  if (!fs.existsSync(ltxPath)) return probes;
  try {
    const raw = fs.readFileSync(ltxPath, 'utf8');
    // Vivado 2018+ writes JSON .ltx; older versions write XML .ltx
    if (raw.trim().startsWith('{')) {
      const parsed = JSON.parse(raw) as {
        ltx_root?: {
          ltx_data?: Array<{
            name?: string;
            debug_cores?: Array<{
              name?: string;
              probes?: Array<{ name?: string; nets?: Array<unknown>; bus_width?: number }>;
            }>;
          }>;
        };
      };
      for (const data of parsed.ltx_root?.ltx_data || []) {
        for (const core of data.debug_cores || []) {
          for (const p of core.probes || []) {
            if (!p.name) continue;
            probes.push({
              name: p.name,
              width: p.bus_width || p.nets?.length || 1,
              ilaCore: core.name || 'u_ila_0',
            });
          }
        }
      }
    } else {
      const regex = /<probe\b[^>]*name="([^"]+)"[^>]*>/gi;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(raw)) !== null) {
        probes.push({ name: m[1], width: 1, ilaCore: 'ila_0' });
      }
    }
  } catch {
    // non-fatal parse failure
  }
  return probes;
}

export function getIlaInfo(
  projectId: number,
  project: ProjectRecord,
  nodes: SchematicNode[]
): IlaInfoResponse {
  const projSafe = sanitizeProjName(project.name);
  const ilaNodes = nodes.filter((n) => n.type === 'ila_probe');
  const ltxPath = path.join(getArtifactsBaseDir(), String(projectId), 'build', `${projSafe}.ltx`);

  if (project.toolchainMode === 'mock') {
    return {
      ok: true,
      mode: 'mock',
      hasLtx: true,
      ltxPath: `build/${projSafe}.ltx`,
      ltxUpdatedAt: new Date().toISOString(),
      hasIlaBlock: true,
      ilaNodeNames: ilaNodes.length > 0 ? ilaNodes.map((n) => n.instanceName) : ['ILA_Probe_0 (mock)'],
      probes: [
        { name: 'm_axis_tdata[15:0]', width: 16, ilaCore: 'ila_0' },
        { name: 'm_axis_tvalid', width: 1, ilaCore: 'ila_0' },
        { name: 'm_axis_tlast', width: 1, ilaCore: 'ila_0' },
      ],
    };
  }

  const hasLtx = fs.existsSync(ltxPath);
  return {
    ok: true,
    mode: 'real',
    hasLtx,
    ltxPath: hasLtx ? `build/${projSafe}.ltx` : null,
    ltxUpdatedAt: hasLtx ? fs.statSync(ltxPath).mtime.toISOString() : null,
    hasIlaBlock: ilaNodes.length > 0,
    ilaNodeNames: ilaNodes.map((n) => n.instanceName),
    probes: hasLtx ? parseLtxProbes(ltxPath) : [],
  };
}

export async function runIlaCapture(
  projectId: number,
  project: ProjectRecord,
  options: { triggerProbe?: string; operator?: string; triggerValue?: string }
): Promise<IlaCaptureResponse> {
  const projSafe = sanitizeProjName(project.name);
  const allowedOps = ['eq', 'neq', 'gt', 'lt', 'gte', 'lte'];
  const op = allowedOps.includes(options.operator || '') ? options.operator! : 'eq';
  const trigVal = (options.triggerValue || '1').trim();
  const safeVal = /^[0-9a-fA-FxXbB_]{1,18}$/.test(trigVal) ? trigVal : '1';
  const trigProbe = (options.triggerProbe || '').trim();

  if (project.toolchainMode === 'mock') {
    const n = 128;
    const tdata = Array.from({ length: n }, (_, i) => Math.round(Math.sin(i * 0.22) * 1400 + (i === 32 ? 900 : 0)));
    const tvalid = Array.from({ length: n }, (_, i) => (i >= 16 && i < 112 ? 1 : 0));
    const tlast = Array.from({ length: n }, (_, i) => (i === 111 ? 1 : 0));
    return {
      ok: true,
      mode: 'mock',
      timestamp: new Date().toISOString(),
      triggerProbe: trigProbe || 'm_axis_tvalid',
      triggerCondition: `${op} ${safeVal}`,
      sampleCount: n,
      triggerIndex: 32,
      signals: [
        { name: 'm_axis_tdata[15:0]', width: 16, values: tdata, hexValues: tdata.map((v) => `0x${(v & 0xffff).toString(16)}`) },
        { name: 'm_axis_tvalid', width: 1, values: tvalid, hexValues: tvalid.map(String) },
        { name: 'm_axis_tlast', width: 1, values: tlast, hexValues: tlast.map(String) },
      ],
      traceLog: ['[MOCK] Simulated Vivado hw_ila capture (128 samples, trigger @ 32).'],
    };
  }

  const status = getLocalToolchainStatus();
  if (!status.tools.vivado.available || !status.tools.vivado.path) {
    return {
      ok: false,
      mode: 'real',
      timestamp: new Date().toISOString(),
      triggerProbe: trigProbe,
      triggerCondition: `${op} ${safeVal}`,
      sampleCount: 0,
      triggerIndex: 0,
      signals: [],
      traceLog: [],
      error: 'Vivado CLI not found. Required for Hardware Manager ILA capture.',
    };
  }

  const artifactDir = path.join(getArtifactsBaseDir(), String(projectId));
  const ltxPath = path.join(artifactDir, 'build', `${projSafe}.ltx`);
  if (!fs.existsSync(ltxPath)) {
    return {
      ok: false,
      mode: 'real',
      timestamp: new Date().toISOString(),
      triggerProbe: trigProbe,
      triggerCondition: `${op} ${safeVal}`,
      sampleCount: 0,
      triggerIndex: 0,
      signals: [],
      traceLog: [],
      error: `Debug probes file missing: build/${projSafe}.ltx. Add an ila_probe block and run Rebuild Bitstream (Full).`,
    };
  }

  const target = sanitizeJtagUrl(project.jtagServer);
  const csvOut = `./build/ila_capture.csv`;
  const safeProbe = /^[a-zA-Z0-9_./\[\]:-]{1,120}$/.test(trigProbe) ? trigProbe : '';

  const tcl = `
open_hw_manager
${target.isAuto ? 'connect_hw_server -allow_non_jtag' : `connect_hw_server -url ${target.hwHostPort} -allow_non_jtag`}
set hw_targets [get_hw_targets]
if {[llength $hw_targets] == 0} { error "No JTAG hardware targets found." }
open_hw_target [lindex $hw_targets 0]
set fpga_dev [lindex [get_hw_devices xc7z010*] 0]
if {$fpga_dev eq ""} { set fpga_dev [lindex [get_hw_devices xc7z*] 0] }
current_hw_device $fpga_dev
set_property PROBES.FILE {./build/${projSafe}.ltx} $fpga_dev
set_property FULL_PROBES.FILE {./build/${projSafe}.ltx} $fpga_dev
refresh_hw_device $fpga_dev
set ila_core [lindex [get_hw_ilas -of_objects $fpga_dev] 0]
if {$ila_core eq ""} { error "No hardware ILA core found in programmed bitstream." }
${
  safeProbe
    ? `set trig_probe [get_hw_probes -of_objects $ila_core "${safeProbe}"]
if {$trig_probe ne ""} {
    set_property TRIGGER_COMPARE_VALUE ${op}${safeVal} $trig_probe
}`
    : ''
}
run_hw_ila $ila_core
wait_on_hw_ila -timeout 10 $ila_core
set ila_data [upload_hw_ila_data $ila_core]
write_hw_ila_data -csv_file -force {${csvOut}} $ila_data
catch {close_hw_target}
catch {disconnect_hw_server}
catch {close_hw_manager}
puts "ZILA_DONE"
`;

  const tmpDir = path.join(artifactDir, '_dbg_tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  const scriptPath = path.join(tmpDir, `ila_capture_${Date.now()}.tcl`);
  fs.writeFileSync(scriptPath, tcl, 'utf8');

  const res = await runCommandBuffered(
    status.tools.vivado.path,
    ['-mode', 'batch', '-nojournal', '-nolog', '-source', scriptPath],
    artifactDir,
    60000
  );
  try {
    fs.unlinkSync(scriptPath);
  } catch {
    // ignore cleanup
  }
  const raw = `${res.stdout}\n${res.stderr}`.trim();
  const lines = raw.split(/\r?\n/).filter(Boolean);
  appendDebugTrace(projectId, `VIVADO_ILA (exit=${res.exitCode})`, lines);

  const absCsv = path.join(artifactDir, 'build', 'ila_capture.csv');
  if (res.exitCode !== 0 || !fs.existsSync(absCsv)) {
    return {
      ok: false,
      mode: 'real',
      timestamp: new Date().toISOString(),
      triggerProbe: trigProbe,
      triggerCondition: `${op} ${safeVal}`,
      sampleCount: 0,
      triggerIndex: 0,
      signals: [],
      traceLog: lines,
      error: `ILA capture failed (exit ${res.exitCode}). Check trace log.`,
    };
  }

  const csvLines = fs.readFileSync(absCsv, 'utf8').split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (csvLines.length < 3) {
    return {
      ok: false,
      mode: 'real',
      timestamp: new Date().toISOString(),
      triggerProbe: trigProbe,
      triggerCondition: `${op} ${safeVal}`,
      sampleCount: 0,
      triggerIndex: 0,
      signals: [],
      traceLog: lines,
      error: 'ILA CSV returned empty data.',
    };
  }

  // Row 0 = headers, Row 1 = radix (sometimes), Row 2+ = samples
  const headers = csvLines[0].split(',').map((h) => h.trim());
  const dataStart = /Radix/i.test(csvLines[1]) ? 2 : 1;
  const rows = csvLines.slice(dataStart, dataStart + 1024);
  const signals: IlaSignalTrace[] = [];
  let triggerIndex = 0;
  const trigColIdx = headers.findIndex((h) => /Trigger/i.test(h));

  for (let c = 0; c < headers.length; c++) {
    const h = headers[c];
    if (/^(Sample in Buffer|Sample in Window|TRIGGER)$/i.test(h)) continue;
    const values: number[] = [];
    const hexValues: string[] = [];
    for (let r = 0; r < rows.length; r++) {
      const cols = rows[r].split(',');
      if (trigColIdx >= 0 && cols[trigColIdx]?.trim() === '1' && triggerIndex === 0) {
        triggerIndex = r;
      }
      const rawVal = (cols[c] || '0').trim();
      hexValues.push(rawVal);
      const parsed = /^[0-9a-fA-F]+$/.test(rawVal) ? parseInt(rawVal, 16) : parseInt(rawVal, 10);
      values.push(Number.isFinite(parsed) ? parsed : 0);
    }
    signals.push({ name: h, width: h.includes(':') ? 16 : 1, values, hexValues });
  }

  return {
    ok: true,
    mode: 'real',
    timestamp: new Date().toISOString(),
    triggerProbe: trigProbe || signals[0]?.name || '',
    triggerCondition: `${op} ${safeVal}`,
    sampleCount: rows.length,
    triggerIndex,
    signals,
    traceLog: lines,
  };
}
