import { spawn, spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { buildRuns, pinMappings, projectGraphs, projects } from '../db/schema';
import { getArtifactsBaseDir, serverLog } from '../logger';
import type {
  BuildCacheStatus,
  CodegenBundle,
  JtagProbeScanResponse,
  PinMapping,
  ProjectRecord,
  SchematicEdge,
  SchematicNode,
  ToolchainBinaryInfo,
  ToolchainStatusResponse,
  ToolchainVerifyCheck,
  ToolchainVerifyResponse,
} from '../../src/shared/types';
import { buildBus } from './buildBus';
import { generateAllCode } from './codeGenerator';

const SAFE_SSH_HOST_RE = /^[a-zA-Z0-9._-]+$/;
const SAFE_JTAG_SERVER_RE = /^((tcp:\/\/|tcp:)?[a-zA-Z0-9._-]+(:\d{1,5})?|auto|local)$/i;
const SAFE_UART_PORT_RE = /^(\/dev\/[a-zA-Z0-9._-]+|COM\d{1,3})$/i;

function normalizeJtagServerUrls(rawInput?: string): {
  valid: boolean;
  xsctUrl: string;
  hwHostPort: string;
  isAuto: boolean;
  isLoopback: boolean;
} {
  const raw = (rawInput || 'tcp:127.0.0.1:3121').trim();
  if (!SAFE_JTAG_SERVER_RE.test(raw)) {
    return {
      valid: false,
      xsctUrl: '',
      hwHostPort: '',
      isAuto: false,
      isLoopback: false,
    };
  }
  if (/^(auto|local)$/i.test(raw)) {
    return {
      valid: true,
      xsctUrl: 'auto',
      hwHostPort: 'auto',
      isAuto: true,
      isLoopback: true,
    };
  }
  const stripped = raw.replace(/^tcp:\/\//i, '').replace(/^tcp:/i, '');
  const hwHostPort = stripped.includes(':') ? stripped : `${stripped}:3121`;
  const host = hwHostPort.split(':')[0]?.toLowerCase() || '127.0.0.1';
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  return {
    valid: true,
    xsctUrl: `tcp:${hwHostPort}`,
    hwHostPort,
    isAuto: false,
    isLoopback,
  };
}

const XILINX_TOOL_PATH_RE =
  /[/\\](Xilinx|AMD|AMDDesignTools|Vivado|Vivado_Lab|Vitis|SDK)[/\\]/i;
const XILINX_ARM_GCC_RE =
  /[/\\](Xilinx|AMD|AMDDesignTools)[/\\].*[/\\](Vitis|SDK)[/\\]|[/\\](Vitis|SDK)[/\\].*[/\\]gnu[/\\]aarch32[/\\]/i;

function findInPath(
  names: string[],
  options?: {
    requirePathRegex?: RegExp;
    rejectPathRegex?: RegExp;
  }
): { hit: string | null; rejected: string | null } {
  const isWin = process.platform === 'win32';
  const finder = isWin ? 'where' : 'which';
  const finderArgs = isWin ? [] : ['-a'];
  const queryNames = isWin
    ? Array.from(
        new Set(
          names.flatMap((n) => (/\.(bat|exe|cmd)$/i.test(n) ? [n] : [`${n}.bat`, `${n}.exe`, n]))
        )
      )
    : names;

  let firstRejected: string | null = null;

  for (const name of queryNames) {
    try {
      const res = spawnSync(finder, [...finderArgs, name], { encoding: 'utf8', shell: false });
      if (res.status === 0 && res.stdout) {
        const lines = res.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => Boolean(l) && fs.existsSync(l));
        if (lines.length === 0) continue;

        const ordered = isWin
          ? [
              ...lines.filter((l) => /\.(bat|cmd)$/i.test(l)),
              ...lines.filter((l) => /\.exe$/i.test(l)),
              ...lines.filter((l) => !/\.(bat|cmd|exe)$/i.test(l)),
            ]
          : lines;

        for (const candidate of ordered) {
          if (options?.requirePathRegex && !options.requirePathRegex.test(candidate)) {
            if (!firstRejected) firstRejected = candidate;
            continue;
          }
          if (options?.rejectPathRegex && options.rejectPathRegex.test(candidate)) {
            if (!firstRejected) firstRejected = candidate;
            continue;
          }
          return { hit: candidate, rejected: firstRejected };
        }
      }
    } catch {
      // ignore missing finder
    }
  }
  return { hit: null, rejected: firstRejected };
}

let activeScanRootsCache: string[] | null = null;

function getCandidateXilinxRoots(): string[] {
  if (activeScanRootsCache) return activeScanRootsCache;
  const isWin = process.platform === 'win32';
  const roots: string[] = [];

  for (const envDir of [
    process.env.XILINX_VIVADO,
    process.env.XILINX_VITIS,
    process.env.XILINX_SDK,
    process.env.XILINX_HLS,
  ]) {
    if (envDir && fs.existsSync(envDir)) {
      roots.push(path.dirname(path.dirname(envDir)));
    }
  }

  for (const binEnv of [
    process.env.VIVADO_BIN,
    process.env.XSCT_BIN,
    process.env.VITIS_BIN,
    process.env.HW_SERVER_BIN,
  ]) {
    if (binEnv && fs.existsSync(binEnv)) {
      // <root>/<Product>/<ver>/bin/<tool> -> go up 3 levels
      roots.push(path.dirname(path.dirname(path.dirname(path.dirname(binEnv)))));
    }
  }

  if (isWin) {
    // Check C:..Z: quickly for standard Xilinx / AMD / AMDDesignTools folders
    for (let code = 67; code <= 90; code++) {
      const drive = `${String.fromCharCode(code)}:\\`;
      if (!fs.existsSync(drive)) continue;
      for (const sub of [
        'Xilinx',
        'AMD',
        'AMDDesignTools',
        'tools\\Xilinx',
        'tools\\AMD',
        'tools\\AMDDesignTools',
      ]) {
        roots.push(path.join(drive, sub));
      }
    }
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const userHome = process.env.USERPROFILE || '';
    roots.push(
      path.join(pf, 'Xilinx'),
      path.join(pf, 'AMD'),
      path.join(pf, 'AMDDesignTools'),
      ...(userHome
        ? [
            path.join(userHome, 'Xilinx'),
            path.join(userHome, 'AMD'),
            path.join(userHome, 'AMDDesignTools'),
          ]
        : [])
    );
  } else {
    roots.push(
      '/tools/Xilinx',
      '/tools/xilinx',
      '/opt/Xilinx',
      '/opt/xilinx',
      '/tools/AMD',
      '/tools/AMDDesignTools',
      '/opt/AMD',
      '/opt/amd',
      '/opt/AMDDesignTools',
      '/usr/local/Xilinx',
      '/usr/local/xilinx',
      '/data/Xilinx',
      '/data/AMDDesignTools',
      path.join(process.env.HOME || '/root', 'Xilinx'),
      path.join(process.env.HOME || '/root', 'AMD'),
      path.join(process.env.HOME || '/root', 'AMDDesignTools')
    );
  }

  const uniqueRoots = Array.from(new Set(roots));
  activeScanRootsCache = uniqueRoots;
  return uniqueRoots;
}

function findInXilinxRoots(subDirs: string[], binName: string): string | null {
  const isWin = process.platform === 'win32';
  const ext = isWin ? '.bat' : '';
  const exeExt = isWin ? '.exe' : '';
  const roots = getCandidateXilinxRoots();

  const tryBinDir = (binDir: string): string | null => {
    const candidates = isWin
      ? [
          path.join(binDir, binName + ext),
          path.join(binDir, binName + exeExt),
          path.join(binDir, binName),
        ]
      : [path.join(binDir, binName)];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  };

  const gnuHostTag = isWin ? 'nt' : 'lin';
  const tryArmGccInBase = (prodVerDir: string): string | null => {
    if (binName !== 'arm-none-eabi-gcc') return null;
    const armCandidates = [
      path.join(prodVerDir, 'gnu', 'aarch32', gnuHostTag, 'gcc-arm-none-eabi', 'bin'),
      path.join(prodVerDir, 'gnu', 'aarch32', gnuHostTag, 'bin'),
    ];
    for (const dir of armCandidates) {
      const hit = tryBinDir(dir);
      if (hit) return hit;
    }
    return null;
  };

  for (const root of roots) {
    if (!fs.existsSync(root)) continue;

    // 1. Classic layout: <root>/<Product>/<version>/bin/<binName>
    for (const product of subDirs) {
      const prodDir = path.join(root, product);
      if (!fs.existsSync(prodDir)) continue;
      try {
        const versions = fs.readdirSync(prodDir).sort().reverse();
        for (const ver of versions) {
          const base = path.join(prodDir, ver);
          const hit = tryArmGccInBase(base) || tryBinDir(path.join(base, 'bin'));
          if (hit) return hit;
        }
      } catch {
        // ignore unreadable dir
      }
    }

    // 2. Unified AMD/Xilinx layout: <root>/<version>/<Product>/bin/<binName>
    try {
      const entries = fs
        .readdirSync(root)
        .filter((e) => /^20\d{2}\.\d+/.test(e))
        .sort()
        .reverse();
      for (const ver of entries) {
        for (const product of subDirs) {
          const base = path.join(root, ver, product);
          const hit = tryArmGccInBase(base) || tryBinDir(path.join(base, 'bin'));
          if (hit) return hit;
        }
      }
    } catch {
      // ignore unreadable dir
    }
  }
  return null;
}

function probeBinary(
  label: string,
  envKey: string,
  cmdNames: string[],
  xilinxProducts: string[] = [],
  options?: {
    requirePathRegex?: RegExp;
    requireMessage?: string;
    rejectPathRegex?: RegExp;
    rejectMessage?: string;
    preferXilinxRootsFirst?: boolean;
  }
): ToolchainBinaryInfo {
  const isWin = process.platform === 'win32';
  const rawEnvOverride = process.env[envKey]?.trim();
  const envOverride = isWin && rawEnvOverride ? rawEnvOverride.replace(/\\\\/g, '\\') : rawEnvOverride;
  let resolved: string | null = null;
  let source: ToolchainBinaryInfo['source'] = 'missing';
  let warning: string | null = null;

  if (envOverride) {
    if (isWin && !/\.(bat|cmd|exe)$/i.test(envOverride)) {
      if (fs.existsSync(`${envOverride}.bat`)) resolved = `${envOverride}.bat`;
      else if (fs.existsSync(`${envOverride}.exe`)) resolved = `${envOverride}.exe`;
      else if (fs.existsSync(envOverride)) resolved = envOverride;
    } else if (fs.existsSync(envOverride)) {
      resolved = envOverride;
    }
    if (resolved) {
      source = 'env';
      if (options?.requirePathRegex && !options.requirePathRegex.test(resolved)) {
        warning =
          options.requireMessage ||
          `${envKey} points outside Xilinx/AMD installation: ${resolved}`;
      } else if (options?.rejectPathRegex?.test(resolved)) {
        warning = options.rejectMessage || `${envKey} points to an incompatible path: ${resolved}`;
      }
    } else {
      warning = `Configured ${envKey} does not exist on disk (${envOverride}); falling back to auto-discovery.`;
    }
  }

  if (!resolved && options?.preferXilinxRootsFirst && xilinxProducts.length > 0) {
    const rootHit = findInXilinxRoots(xilinxProducts, cmdNames[0]);
    if (rootHit) {
      resolved = rootHit;
      source = 'xilinx_root';
      warning = null;
    }
  }

  if (!resolved) {
    const { hit: pathHit, rejected } = findInPath(cmdNames, {
      requirePathRegex: options?.requirePathRegex,
      rejectPathRegex: options?.rejectPathRegex,
    });
    if (pathHit) {
      resolved = pathHit;
      source = 'path';
    } else {
      if (rejected) {
        warning =
          (options?.rejectPathRegex?.test(rejected)
            ? options?.rejectMessage
            : options?.requireMessage) ||
          `Ignored non-Xilinx ${label} on PATH (${rejected}); only Xilinx/AMD Vivado/Vitis/SDK installations are supported.`;
      }
      if (xilinxProducts.length > 0) {
        const rootHit = findInXilinxRoots(xilinxProducts, cmdNames[0]);
        if (rootHit) {
          resolved = rootHit;
          source = 'xilinx_root';
          warning = null;
        }
      }
    }
  }

  let version: string | null = null;
  if (resolved) {
    const match = resolved.match(/[/\\](20\d{2}\.\d+)[/\\]/);
    if (match) version = match[1];
  }

  return {
    name: label,
    available: Boolean(resolved),
    path: resolved,
    version,
    source,
    warning,
  };
}

const TOOLCHAIN_CACHE_TTL_MS = 60_000;
let cachedToolchainStatus: ToolchainStatusResponse | null = null;
let cachedToolchainEnvKey = '';
let cachedToolchainAt = 0;

function getToolchainCacheKey(): string {
  return [
    process.env.VIVADO_BIN || '',
    process.env.XSCT_BIN || '',
    process.env.VITIS_BIN || '',
    process.env.HW_SERVER_BIN || '',
    process.env.BOOTGEN_BIN || '',
    process.env.ARM_GCC_BIN || '',
    process.env.SSH_BIN || '',
    process.env.XILINX_VIVADO || '',
    process.env.XILINX_VITIS || '',
    process.env.XILINX_SDK || '',
    process.env.ARTIFACTS_DIR || '',
    process.env.PATH || process.env.Path || '',
  ].join('|');
}

export function getLocalToolchainStatus(forceRefresh = false): ToolchainStatusResponse {
  const envKey = getToolchainCacheKey();
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedToolchainStatus &&
    cachedToolchainEnvKey === envKey &&
    now - cachedToolchainAt < TOOLCHAIN_CACHE_TTL_MS
  ) {
    return cachedToolchainStatus;
  }

  activeScanRootsCache = null;
  try {
    const vivado = probeBinary('vivado', 'VIVADO_BIN', ['vivado'], ['Vivado'], {
      requirePathRegex: XILINX_TOOL_PATH_RE,
    });
  // Strictly resolve XSCT from Vitis / SDK (Vivado-only xsct/xsdb lacks platform create & FreeRTOS embeddedsw)
  const xsct = probeBinary('xsct', 'XSCT_BIN', ['xsct'], ['Vitis', 'SDK'], {
    requirePathRegex: XILINX_TOOL_PATH_RE,
    rejectPathRegex: /[/\\]Vivado[/\\]/i,
    rejectMessage:
      'Detected xsct inside Vivado directory instead of Vitis/SDK; Vivado XSCT cannot build FreeRTOS BSP/ELF.',
  });
  const vitis = probeBinary('vitis', 'VITIS_BIN', ['vitis'], ['Vitis'], {
    requirePathRegex: XILINX_TOOL_PATH_RE,
  });
  const hwServer = probeBinary(
    'hw_server',
    'HW_SERVER_BIN',
    ['hw_server'],
    ['Vivado', 'Vitis', 'Vivado_Lab', 'SDK'],
    { requirePathRegex: XILINX_TOOL_PATH_RE }
  );
  const bootgen = probeBinary('bootgen', 'BOOTGEN_BIN', ['bootgen'], ['Vitis', 'Vivado', 'SDK'], {
    requirePathRegex: XILINX_TOOL_PATH_RE,
  });
  // Strictly resolve arm-none-eabi-gcc from Xilinx Vitis/SDK — never pick up STM32CubeIDE, Keil, Arduino, etc.
  const armGcc = probeBinary(
    'arm-none-eabi-gcc',
    'ARM_GCC_BIN',
    ['arm-none-eabi-gcc'],
    ['Vitis', 'SDK'],
    {
      preferXilinxRootsFirst: true,
      requirePathRegex: XILINX_ARM_GCC_RE,
      requireMessage:
        'Ignored non-Xilinx arm-none-eabi-gcc outside Vitis/SDK (e.g. STM32CubeIDE/Keil/Arm GNU). Only Xilinx Vitis/SDK GNU AArch32 toolchain is accepted.',
    }
  );
  const ssh = probeBinary('ssh', 'SSH_BIN', ['ssh']);

  const artifactsDir = getArtifactsBaseDir();
  const warnings: string[] = [];

  for (const tool of [vivado, xsct, vitis, hwServer, bootgen, armGcc, ssh]) {
    if (tool.warning) warnings.push(`${tool.name}: ${tool.warning}`);
  }

  if (vivado.available && !xsct.available) {
    if (vitis.available) {
      warnings.push(
        `Vitis (${vitis.version || 'detected'}) was found without classic 'xsct' (Vitis 2025.1+ removed xsct). Install Vitis 2022.1–2024.2 for automated FreeRTOS BSP builds.`
      );
    } else {
      warnings.push(
        'Vivado is installed, but Vitis/XSCT was not found. PL bitstream synthesis works, while PS FreeRTOS ELF compilation requires Vitis.'
      );
    }
  }

  if (vivado.version && xsct.version && vivado.version !== xsct.version) {
    warnings.push(
      `Version mismatch: Vivado (${vivado.version}) vs Vitis XSCT (${xsct.version}). Mismatched .xsa archives can fail in Vitis platform create.`
    );
  }

  if (/\s/.test(artifactsDir)) {
    warnings.push(
      `Workspace path "${artifactsDir}" contains spaces, which breaks Xilinx Vitis GNU Make / Eclipse CDT. Set ARTIFACTS_DIR to a space-free path (e.g. C:\\zynq_ws or /tmp/zynq_ws) in .env.`
    );
  }

  if (process.platform === 'win32' && artifactsDir.length > 90) {
    warnings.push(
      `Windows workspace path is ${artifactsDir.length} chars; deep Vitis BSP paths may exceed 260-char MAX_PATH. Set ARTIFACTS_DIR=C:\\zynq_ws in .env.`
    );
  }

    const result: ToolchainStatusResponse = {
      platform: `${process.platform}-${process.arch}`,
      readyForVivado: vivado.available,
      readyForVitis: xsct.available,
      readyForBootgen: bootgen.available,
      readyForJtag: xsct.available || vivado.available,
      artifactsDir,
      warnings,
      tools: {
        vivado,
        xsct,
        vitis,
        hwServer,
        bootgen,
        armGcc,
        ssh,
      },
    };
    cachedToolchainStatus = result;
    cachedToolchainEnvKey = envKey;
    cachedToolchainAt = Date.now();
    return result;
  } finally {
    activeScanRootsCache = null;
  }
}

export function getDefaultToolchainMode(status?: ToolchainStatusResponse): 'real' | 'mock' {
  const tc = status ?? getLocalToolchainStatus();
  const allReady =
    tc.tools.vivado.available &&
    tc.tools.xsct.available &&
    tc.tools.hwServer.available &&
    tc.tools.bootgen.available &&
    tc.tools.armGcc.available;
  return allReady ? 'real' : 'mock';
}

export function writeWorkspaceArtifacts(
  projectId: number,
  project: ProjectRecord,
  nodes: SchematicNode[],
  edges: SchematicEdge[],
  pins: PinMapping[]
) {
  const artifactDir = path.join(getArtifactsBaseDir(), String(projectId));
  const rtlDir = path.join(artifactDir, 'rtl');
  const srcDir = path.join(artifactDir, 'src');
  const driversDir = path.join(srcDir, 'drivers');
  const buildDir = path.join(artifactDir, 'build');

  fs.mkdirSync(rtlDir, { recursive: true });
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(driversDir, { recursive: true });
  fs.mkdirSync(buildDir, { recursive: true });

  const bundle = generateAllCode(project, nodes, edges, pins);

  // Clean stale generated RTL & driver files from previous graph states so Vitis/Vivado only compile active blocks
  const activeRtl = new Set(bundle.verilogFiles.map((f) => f.filename));
  for (const f of fs.readdirSync(rtlDir)) {
    if (f.endsWith('.v') && !activeRtl.has(f)) {
      fs.unlinkSync(path.join(rtlDir, f));
    }
  }
  const activeDrivers = new Set(
    (bundle.driverFiles || []).flatMap((d) => [d.filename, d.headerFilename])
  );
  for (const f of fs.readdirSync(driversDir)) {
    if ((f.endsWith('.c') || f.endsWith('.h')) && !activeDrivers.has(f)) {
      fs.unlinkSync(path.join(driversDir, f));
    }
  }

  for (const vf of bundle.verilogFiles) {
    fs.writeFileSync(path.join(rtlDir, vf.filename), vf.content, 'utf8');
  }
  for (const df of bundle.driverFiles || []) {
    fs.writeFileSync(path.join(driversDir, df.headerFilename), df.headerContent, 'utf8');
    fs.writeFileSync(path.join(driversDir, df.filename), df.sourceContent, 'utf8');
  }
  fs.writeFileSync(path.join(srcDir, bundle.cFilename), bundle.cCode, 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'design_1.tcl'), bundle.vivadoTcl, 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'ebaz4205.xdc'), bundle.xdc, 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'vitis_build.tcl'), bundle.vitisTcl, 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'flash_jtag.tcl'), bundle.flashJtagTcl, 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'program_pl_jtag.tcl'), bundle.programPlJtagTcl, 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'Makefile'), bundle.makefile, 'utf8');

  return { artifactDir, bundle };
}

/**
 * Case-insensitive Windows-safe PATH merge.
 * On Windows, process.env normally uses key 'Path' (not 'PATH'); spreading { ...process.env, PATH }
 * produces duplicate keys where CreateProcess may pick the un-updated 'Path'.
 */
function buildToolEnv(): NodeJS.ProcessEnv {
  const status = getLocalToolchainStatus();
  const resolvedBins = [
    process.env.VIVADO_BIN,
    process.env.XSCT_BIN,
    process.env.VITIS_BIN,
    process.env.HW_SERVER_BIN,
    process.env.BOOTGEN_BIN,
    process.env.ARM_GCC_BIN,
    status.tools.vivado.path,
    status.tools.xsct.path,
    status.tools.vitis.path,
    status.tools.hwServer.path,
    status.tools.bootgen.path,
    status.tools.armGcc.path,
  ];
  const extraDirs = Array.from(
    new Set(
      resolvedBins
        .filter((p): p is string => Boolean(p && fs.existsSync(p)))
        .map((p) => path.dirname(p))
    )
  );

  const envCopy: NodeJS.ProcessEnv = { ...process.env };
  const pathKey = Object.keys(envCopy).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const currentPath = envCopy[pathKey] || '';

  if (extraDirs.length > 0) {
    const merged = Array.from(
      new Set([...extraDirs, ...currentPath.split(path.delimiter).filter(Boolean)])
    ).join(path.delimiter);
    for (const k of Object.keys(envCopy)) {
      if (k.toUpperCase() === 'PATH') delete envCopy[k];
    }
    envCopy[path.delimiter === ';' ? 'Path' : 'PATH'] = merged;
  }

  // Ensure XILINX_VIVADO / XILINX_VITIS match discovered binaries when server starts without settings64
  if (status.tools.vivado.path) {
    const vivRoot = path.dirname(path.dirname(status.tools.vivado.path));
    if (fs.existsSync(vivRoot)) envCopy.XILINX_VIVADO = vivRoot;
  }
  const vitisBin = status.tools.xsct.path || status.tools.vitis.path;
  if (vitisBin) {
    const vitisRoot = path.dirname(path.dirname(vitisBin));
    if (fs.existsSync(vitisRoot)) envCopy.XILINX_VITIS = vitisRoot;
  }

  return envCopy;
}

function killProcessTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === 'win32') {
    // On Windows, cmd.exe /c vivado.bat spawns child vivado.exe / xsct.exe / hw_server.exe;
    // child.kill() alone leaves Xilinx executables orphaned locking JTAG/files.
    try {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        shell: false,
      });
    } catch {
      // ignore taskkill error
    }
  } else {
    try {
      process.kill(pid, 'SIGTERM');
      setTimeout(() => {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // already terminated
        }
      }, 500);
    } catch {
      // already terminated
    }
  }
}

function runSpawnedCommand(
  binPath: string,
  args: string[],
  cwd: string,
  onLine: (line: string) => void,
  timeoutMs?: number
): Promise<number> {
  return new Promise((resolve, reject) => {
    const isWinBat = process.platform === 'win32' && /\.(bat|cmd)$/i.test(binPath);
    const cmd = isWinBat ? process.env.ComSpec || 'cmd.exe' : binPath;
    const cmdArgs = isWinBat ? ['/d', '/c', binPath, ...args] : args;

    const child = spawn(cmd, cmdArgs, {
      cwd,
      shell: false,
      env: buildToolEnv(),
    });

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        killProcessTree(child.pid);
        resolve(124);
      }, timeoutMs);
    }

    // Carry-over line buffering prevents partial Windows pipe chunks from splitting single log lines
    let stdoutCarry = '';
    let stderrCarry = '';

    const handleChunk = (chunk: Buffer, isStderr: boolean) => {
      const incoming = chunk.toString('utf8');
      const combined = (isStderr ? stderrCarry : stdoutCarry) + incoming;
      const lines = combined.split(/\r?\n/);
      const tail = lines.pop() ?? '';
      if (isStderr) stderrCarry = tail;
      else stdoutCarry = tail;

      for (const raw of lines) {
        const line = raw.trimEnd();
        if (line.length > 0) onLine(isStderr ? `[STDERR] ${line}` : line);
      }
    };

    const flushCarries = () => {
      if (stdoutCarry.trim().length > 0) onLine(stdoutCarry.trimEnd());
      if (stderrCarry.trim().length > 0) onLine(`[STDERR] ${stderrCarry.trimEnd()}`);
      stdoutCarry = '';
      stderrCarry = '';
    };

    child.stdout.on('data', (d: Buffer) => handleChunk(d, false));
    child.stderr.on('data', (d: Buffer) => handleChunk(d, true));

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      flushCarries();
      if (settled) return;
      settled = true;
      reject(err);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      flushCarries();
      if (settled) return;
      settled = true;
      resolve(code ?? 1);
    });
  });
}

function loadProjectBundleInput(projectId: number) {
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get() as
    | ProjectRecord
    | undefined;
  if (!project) return null;

  const graphRow = db
    .select()
    .from(projectGraphs)
    .where(eq(projectGraphs.projectId, projectId))
    .get();
  const pins = db
    .select()
    .from(pinMappings)
    .where(eq(pinMappings.projectId, projectId))
    .all() as PinMapping[];

  const nodes: SchematicNode[] = graphRow ? JSON.parse(graphRow.nodesJson) : [];
  const edges: SchematicEdge[] = graphRow ? JSON.parse(graphRow.edgesJson) : [];
  return { project, nodes, edges, pins };
}

function describeFileStat(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    return `present (${st.size.toLocaleString()} bytes, mtime ${st.mtime.toISOString()})`;
  } catch {
    return 'missing';
  }
}

function createBuildLogger(buildId: number, stage: string, projectId: number, runLogFile?: string) {
  const logLines: string[] = [];
  const append = (line: string) => {
    logLines.push(line);
    db.update(buildRuns)
      .set({ logsText: logLines.join('\n'), status: 'running' })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitLine(buildId, line);
    if (runLogFile) {
      try {
        fs.mkdirSync(path.dirname(runLogFile), { recursive: true });
        fs.appendFileSync(runLogFile, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
      } catch {
        // non-fatal
      }
    }
  };

  const fail = (startedAt: number, reason: string, hint?: string) => {
    append(`[ERROR] ${reason}`);
    if (hint) append(`[HINT] ${hint}`);
    const durationMs = Date.now() - startedAt;
    append(`[TRACE] Build #${buildId} (${stage}) FAILED in ${(durationMs / 1000).toFixed(2)}s.`);
    serverLog('ERROR', `RUNNER:${stage}`, reason, { buildId, projectId, durationMs });
    db.update(buildRuns)
      .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitComplete(buildId, 'failed', null, durationMs);
  };

  const succeed = (startedAt: number, artifactPath: string) => {
    const durationMs = Date.now() - startedAt;
    append(`[OK] Build #${buildId} (${stage}) succeeded in ${(durationMs / 1000).toFixed(2)}s -> ${artifactPath}`);
    serverLog('INFO', `RUNNER:${stage}`, `Succeeded -> ${artifactPath}`, {
      buildId,
      projectId,
      durationMs,
    });
    db.update(buildRuns)
      .set({ status: 'success', artifactPath, durationMs, logsText: logLines.join('\n') })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitComplete(buildId, 'success', artifactPath, durationMs);
  };

  return { logLines, append, fail, succeed };
}

function classifyXilinxFailureHint(stage: string, logLines: string[]): string | undefined {
  const joined = logLines.join('\n');
  if (/libtinfo\.so\.5|libncurses\.so\.5|error while loading shared libraries/i.test(joined)) {
    return 'Missing legacy ncurses/tinfo library on Linux. Install libtinfo5 / ncurses-compat-libs (e.g. Ubuntu: sudo apt install libtinfo5 libncurses5).';
  }
  if (/Common 17-345|valid license was not found|FLEXlm|No such feature exists/i.test(joined)) {
    return 'Vivado reported a missing IP/device license. Check XILINXD_LICENSE_FILE / Vivado License Manager.';
  }
  if (/MAX_PATH|filename or extension is too long|The system cannot find the path specified/i.test(joined)) {
    return 'Path length exceeded Windows MAX_PATH. Set ARTIFACTS_DIR=C:\\zynq_ws in .env and restart the server.';
  }
  if (/invalid command name "platform"|invalid command name "app"/i.test(joined)) {
    return 'XSCT lacks Vitis SDK commands (likely pointed at Vivado-only xsct instead of Vitis/<ver>/bin/xsct). Verify XSCT_BIN in .env.';
  }
  if (/Cannot clean \.\/vitis_ws|Permission denied|used by another process/i.test(joined)) {
    return 'Another Vitis/XSCT or file handle is locking vitis_ws. Close external Vitis GUIs or kill orphaned hw_server/xsct processes.';
  }
  if (/no hardware targets|No Xilinx JTAG|Could not find .* target|Connection refused/i.test(joined)) {
    return 'JTAG probe or hw_server target not reachable. Check USB cable, board power, cable drivers/udev rules, and click Scan JTAG Probes.';
  }
  if (stage === 'vitis' && /Unsupported hardware|XSA.*version/i.test(joined)) {
    return 'Vivado .xsa version is incompatible with this Vitis XSCT version. Align Vivado and Vitis versions.';
  }
  return undefined;
}

export function cleanupStaleRunningBuilds(): number {
  try {
    const stale = db
      .select()
      .from(buildRuns)
      .where(eq(buildRuns.status, 'running'))
      .all();
    if (stale.length === 0) return 0;
    const nowNote = `\n[WARN] Marked failed on backend restart (${new Date().toISOString()}) — previous process exited before completion.`;
    for (const row of stale) {
      db.update(buildRuns)
        .set({
          status: 'failed',
          logsText: (row.logsText || '') + nowNote,
        })
        .where(eq(buildRuns.id, row.id))
        .run();
    }
    serverLog('WARN', 'STARTUP', `Cleaned up ${stale.length} stale 'running' build row(s) left by prior shutdown.`);
    return stale.length;
  } catch {
    return 0;
  }
}

export async function verifyLiveToolchain(): Promise<ToolchainVerifyResponse> {
  const status = getLocalToolchainStatus(true);
  const checks: ToolchainVerifyCheck[] = [];
  const artifactsDir = status.artifactsDir || getArtifactsBaseDir();

  // 1. Workspace directory writability, space & length check
  try {
    fs.mkdirSync(artifactsDir, { recursive: true });
    const probeFile = path.join(artifactsDir, `.write_probe_${Date.now()}`);
    fs.writeFileSync(probeFile, 'ok', 'utf8');
    fs.unlinkSync(probeFile);
    if (/\s/.test(artifactsDir)) {
      checks.push({
        id: 'workspace',
        label: 'Workspace Directory',
        status: 'fail',
        detail: `Writable, but contains spaces (${artifactsDir}). Vitis Make fails with spaces; set ARTIFACTS_DIR=C:\\zynq_ws or /tmp/zynq_ws.`,
      });
    } else if (process.platform === 'win32' && artifactsDir.length > 90) {
      checks.push({
        id: 'workspace',
        label: 'Workspace Directory',
        status: 'warn',
        detail: `Writable (${artifactsDir.length} chars). Consider ARTIFACTS_DIR=C:\\zynq_ws to stay well under Windows MAX_PATH.`,
      });
    } else {
      checks.push({
        id: 'workspace',
        label: 'Workspace Directory',
        status: 'pass',
        detail: `Writable & clean (${artifactsDir})`,
      });
    }
  } catch (err) {
    checks.push({
      id: 'workspace',
      label: 'Workspace Directory',
      status: 'fail',
      detail: `Not writable (${artifactsDir}): ${(err as Error).message}`,
    });
  }

  // 2. Vivado live execution probe
  if (status.tools.vivado.available && status.tools.vivado.path) {
    const out: string[] = [];
    try {
      const code = await runSpawnedCommand(
        status.tools.vivado.path,
        ['-version'],
        artifactsDir,
        (l) => out.push(l),
        15000
      );
      const banner = out.find((l) => /Vivado v/i.test(l)) || out[0] || `exit ${code}`;
      checks.push({
        id: 'vivado',
        label: 'Vivado CLI (-version)',
        status: code === 0 ? 'pass' : 'fail',
        detail: code === 0 ? banner : `Exit ${code}: ${banner}`,
      });
    } catch (err) {
      checks.push({
        id: 'vivado',
        label: 'Vivado CLI (-version)',
        status: 'fail',
        detail: (err as Error).message,
      });
    }
  } else {
    checks.push({
      id: 'vivado',
      label: 'Vivado CLI',
      status: 'warn',
      detail: status.tools.vivado.warning || 'Not found on host (PL synthesis requires Vivado; Mock Runner works without it).',
    });
  }

  // 3. Vitis XSCT live script probe (using temp .tcl file — Windows .bat safe)
  if (status.tools.xsct.available && status.tools.xsct.path) {
    const tmpDir = path.join(artifactsDir, '_jtag_tmp');
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpTcl = path.join(tmpDir, `verify_${Date.now()}.tcl`);
    fs.writeFileSync(tmpTcl, 'puts "XSCT_VERIFY_OK"\nexit\n', 'utf8');
    const out: string[] = [];
    try {
      const code = await runSpawnedCommand(
        status.tools.xsct.path,
        [tmpTcl],
        tmpDir,
        (l) => out.push(l),
        20000
      );
      const sawOk = out.some((l) => l.includes('XSCT_VERIFY_OK'));
      const hint = code !== 0 ? classifyXilinxFailureHint('vitis', out) : undefined;
      checks.push({
        id: 'xsct',
        label: 'Vitis XSCT CLI',
        status: code === 0 && sawOk ? 'pass' : 'fail',
        detail:
          code === 0 && sawOk
            ? `Executed cleanly (${status.tools.xsct.version || status.tools.xsct.path})`
            : `Exit ${code}${hint ? ` — ${hint}` : ` (${out.slice(-2).join(' | ')})`}`,
      });
    } catch (err) {
      checks.push({
        id: 'xsct',
        label: 'Vitis XSCT CLI',
        status: 'fail',
        detail: (err as Error).message,
      });
    } finally {
      try {
        if (fs.existsSync(tmpTcl)) fs.unlinkSync(tmpTcl);
      } catch {
        // ignore
      }
    }
  } else {
    checks.push({
      id: 'xsct',
      label: 'Vitis XSCT CLI',
      status: 'warn',
      detail: status.tools.xsct.warning || 'Vitis XSCT not found (FreeRTOS ELF build requires Vitis 2020.2–2024.2).',
    });
  }

  // 4. Bootgen & ARM GCC probe
  if (status.tools.armGcc.available && status.tools.armGcc.path) {
    const out: string[] = [];
    try {
      const code = await runSpawnedCommand(
        status.tools.armGcc.path,
        ['--version'],
        artifactsDir,
        (l) => out.push(l),
        8000
      );
      checks.push({
        id: 'arm_gcc',
        label: 'ARM Cross-Compiler (arm-none-eabi-gcc)',
        status: code === 0 ? 'pass' : 'fail',
        detail: out[0] || `exit ${code}`,
      });
    } catch (err) {
      checks.push({
        id: 'arm_gcc',
        label: 'ARM Cross-Compiler',
        status: 'fail',
        detail: (err as Error).message,
      });
    }
  } else {
    checks.push({
      id: 'arm_gcc',
      label: 'ARM Cross-Compiler',
      status: 'warn',
      detail: 'Not detected directly (XSCT uses Vitis internal GNU toolchain).',
    });
  }

  // 5. Linux JTAG udev rules & shared libs advisory
  if (process.platform === 'linux') {
    const udevFiles = fs.existsSync('/etc/udev/rules.d')
      ? fs.readdirSync('/etc/udev/rules.d').filter((f) => /xilinx|digilent|ftdi/i.test(f))
      : [];
    checks.push({
      id: 'linux_udev',
      label: 'Linux JTAG USB Udev Rules',
      status: udevFiles.length > 0 ? 'pass' : 'warn',
      detail:
        udevFiles.length > 0
          ? `Found rules: ${udevFiles.join(', ')}`
          : 'No Xilinx/Digilent udev rules in /etc/udev/rules.d. Run <Vivado>/data/xicom/cable_drivers/lin64/install_script/install_drivers/install_drivers for non-root JTAG.',
    });
  }

  // 6. Compatibility warnings
  for (const w of status.warnings || []) {
    checks.push({
      id: `warn_${checks.length}`,
      label: 'Compatibility Advisory',
      status: 'warn',
      detail: w,
    });
  }

  const ok = !checks.some((c) => c.status === 'fail');
  serverLog(ok ? 'INFO' : 'WARN', 'TOOLCHAIN_VERIFY', `Live toolchain verification completed (ok=${ok})`, {
    pass: checks.filter((c) => c.status === 'pass').length,
    warn: checks.filter((c) => c.status === 'warn').length,
    fail: checks.filter((c) => c.status === 'fail').length,
  });

  return {
    ok,
    platform: status.platform,
    verifiedAt: new Date().toISOString(),
    checks,
    status,
  };
}

export const VIVADO_CACHE_VERSION = 3;

export interface VivadoCacheManifest {
  cacheVersion?: number;
  hwHash: string;
  bdHash: string;
  rtlHash: string;
  xdcHash: string;
  xsaSha256?: string;
  succeeded: boolean;
  updatedAt: string;
}

interface VitisCacheManifest {
  psHash: string;
  hwHash: string | null;
  xsaMtime: number;
  xsaSha256?: string;
  succeeded: boolean;
  updatedAt: string;
}

interface VitisBspMeta {
  vitisTclHash: string;
  xsaSha256: string;
  xsaSize: number;
  xsaMtime: number;
  updatedAt: string;
}

function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function sha256File(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(filePath));
    return hash.digest('hex');
  } catch {
    return null;
  }
}

function normalizeTextForHash(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

export function computeVivadoInputHashes(
  vivadoTcl: string,
  xdc: string,
  verilogFiles: Array<{ filename: string; content: string }>,
  cCode = '',
  driverFiles: Array<{ filename: string; headerFilename: string; headerContent: string; sourceContent: string }> = [],
  vitisTcl = ''
) {
  const sortedRtl = [...verilogFiles]
    .sort((a, b) => a.filename.localeCompare(b.filename))
    .map((f) => `---${f.filename}---\n${normalizeTextForHash(f.content)}`)
    .join('\n');
  const sortedDrivers = [...driverFiles]
    .sort((a, b) => a.filename.localeCompare(b.filename))
    .map(
      (f) =>
        `---${f.headerFilename}---\n${normalizeTextForHash(f.headerContent)}\n---${f.filename}---\n${normalizeTextForHash(f.sourceContent)}`
    )
    .join('\n');
  const bdHash = sha256Text(normalizeTextForHash(vivadoTcl));
  const rtlHash = sha256Text(sortedRtl);
  const xdcHash = sha256Text(normalizeTextForHash(xdc));
  const psHash = sha256Text(
    `${normalizeTextForHash(cCode)}\n${sortedDrivers}\n${normalizeTextForHash(vitisTcl)}`
  );
  const hwHash = sha256Text(`v${VIVADO_CACHE_VERSION}\n${bdHash}\n${rtlHash}\n${xdcHash}`);
  return { hwHash, bdHash, rtlHash, xdcHash, psHash };
}

function wipeStaleVivadoOutputs(
  artifactDir: string,
  projSafe: string,
  append: (line: string) => void,
  wipeProjectDir: boolean
): void {
  const buildDir = path.join(artifactDir, 'build');
  const staleFiles = [
    `${projSafe}.bit`,
    `${projSafe}.xsa`,
    `${projSafe}.ltx`,
    'ebaz_freertos.elf',
    'BOOT.BIN',
    'fsbl.elf',
    'boot.bif',
    '.bd_ready',
    'last_routed.dcp',
    '.vitis_cache.json',
    '.vitis_bsp_hash',
    '.vitis_bsp_meta.json',
  ];
  for (const name of staleFiles) {
    const target = path.join(buildDir, name);
    if (!fs.existsSync(target)) continue;
    try {
      fs.unlinkSync(target);
      append(`[CLEAN] Removed stale build/${name}`);
    } catch (err) {
      append(`[WARN] Could not remove stale build/${name}: ${(err as Error).message}`);
    }
  }
  if (wipeProjectDir) {
    for (const dirName of ['vivado_proj', 'vitis_ws']) {
      const targetDir = path.join(artifactDir, dirName);
      if (!fs.existsSync(targetDir)) continue;
      try {
        fs.rmSync(targetDir, { recursive: true, force: true });
        append(`[CLEAN] Removed stale ${dirName}/ directory for clean full rebuild`);
      } catch (err) {
        append(`[WARN] Could not fully remove ${dirName}/: ${(err as Error).message}`);
      }
    }
  }
}

export function invalidateVivadoCacheFiles(projectId: number): void {
  const buildDir = path.join(getArtifactsBaseDir(), String(projectId), 'build');
  for (const name of [
    '.vivado_cache.json',
    '.bd_ready',
    'last_routed.dcp',
    '.vitis_bsp_hash',
    '.vitis_bsp_meta.json',
    '.vitis_cache.json',
  ]) {
    const target = path.join(buildDir, name);
    try {
      if (fs.existsSync(target)) fs.unlinkSync(target);
    } catch {
      // ignore cleanup errors
    }
  }
}

export function computeProjectCacheStatus(
  projectId: number,
  project: ProjectRecord,
  codegen: CodegenBundle
): BuildCacheStatus {
  const projSafe = project.name.replace(/[^a-zA-Z0-9_]/g, '_');
  const artifactDir = path.join(getArtifactsBaseDir(), String(projectId));
  const buildDir = path.join(artifactDir, 'build');
  const bitOut = path.join(buildDir, `${projSafe}.bit`);
  const legacyBitOut = path.join(artifactDir, `${projSafe}.bit`);
  const xsaOut = path.join(buildDir, `${projSafe}.xsa`);
  const legacyXsaOut = path.join(artifactDir, `${projSafe}.xsa`);
  const ltxOut = path.join(buildDir, `${projSafe}.ltx`);
  const elfOut = path.join(buildDir, 'ebaz_freertos.elf');
  const xprPath = path.join(artifactDir, 'vivado_proj', `${projSafe}.xpr`);
  const bdReadyPath = path.join(buildDir, '.bd_ready');
  const cachePath = path.join(buildDir, '.vivado_cache.json');
  const vitisCachePath = path.join(buildDir, '.vitis_cache.json');

  const activeBit = fs.existsSync(bitOut) ? bitOut : fs.existsSync(legacyBitOut) ? legacyBitOut : null;
  const activeXsa = fs.existsSync(xsaOut) ? xsaOut : fs.existsSync(legacyXsaOut) ? legacyXsaOut : null;
  const hasBit = Boolean(activeBit);
  const hasXsa = Boolean(activeXsa);
  const hasLtx = fs.existsSync(ltxOut);
  const hasElf = fs.existsSync(elfOut);
  const bitUpdatedAt = activeBit ? fs.statSync(activeBit).mtime.toISOString() : null;
  const xsaUpdatedAt = activeXsa ? fs.statSync(activeXsa).mtime.toISOString() : null;
  const elfUpdatedAt = hasElf ? fs.statSync(elfOut).mtime.toISOString() : null;

  const hashes = computeVivadoInputHashes(
    codegen.vivadoTcl,
    codegen.xdc,
    codegen.verilogFiles,
    codegen.cCode,
    codegen.driverFiles,
    codegen.vitisTcl
  );

  let prevCache: VivadoCacheManifest | null = null;
  if (fs.existsSync(cachePath)) {
    try {
      prevCache = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as VivadoCacheManifest;
    } catch {
      prevCache = null;
    }
  }

  let prevVitis: VitisCacheManifest | null = null;
  if (fs.existsSync(vitisCachePath)) {
    try {
      prevVitis = JSON.parse(fs.readFileSync(vitisCachePath, 'utf8')) as VitisCacheManifest;
    } catch {
      prevVitis = null;
    }
  }

  const changedParts: BuildCacheStatus['changedParts'] = [];
  let plan: BuildCacheStatus['plan'] = 'none';
  let reason = 'No bitstream cache yet — first PL build will run full synthesis.';

  if (!prevCache || !prevCache.succeeded) {
    if (hasBit && hasXsa) {
      changedParts.push('schema');
      plan = 'full';
      reason = 'Legacy or unverified bitstream cache — full rebuild recommended.';
    } else if (hasBit && !hasXsa) {
      changedParts.push('artifacts');
      plan = 'full';
      reason = 'Imported .bit present without matching build cache — run full PL build to sync XSA.';
    }
  } else {
    const schemaOutdated = prevCache.cacheVersion !== VIVADO_CACHE_VERSION;
    const bdChanged = prevCache.bdHash !== hashes.bdHash;
    const rtlChanged = prevCache.rtlHash !== hashes.rtlHash;
    const xdcChanged = prevCache.xdcHash !== hashes.xdcHash;

    if (schemaOutdated) changedParts.push('schema');
    if (bdChanged) changedParts.push('bd');
    if (rtlChanged) changedParts.push('rtl');
    if (xdcChanged) changedParts.push('xdc');
    if (!hasBit || !hasXsa) changedParts.push('artifacts');

    if (
      !schemaOutdated &&
      prevCache.hwHash === hashes.hwHash &&
      hasBit &&
      hasXsa
    ) {
      plan = 'cached';
      reason = 'PL inputs match last successful build — cache is up to date.';
    } else if (schemaOutdated || bdChanged) {
      plan = 'full';
      reason = schemaOutdated
        ? 'Generator/cache version updated — full PL rebuild required.'
        : 'Block Design, IP parameters, or clock changed — full PL rebuild required.';
    } else if (fs.existsSync(xprPath) && fs.existsSync(bdReadyPath)) {
      if (rtlChanged) {
        plan = 'synth_impl';
        reason = 'Custom Verilog RTL changed — incremental Synth + P&R + Bitstream (reuses OOC IPs).';
      } else if (xdcChanged) {
        plan = 'impl_only';
        reason = 'XDC pin constraints changed — P&R + Bitstream only (reuses Synthesis).';
      } else {
        plan = 'impl_only';
        reason = 'Bitstream artifact missing — re-running P&R + Bitstream.';
      }
    } else {
      plan = 'full';
      reason = rtlChanged
        ? 'Verilog RTL changed (no project checkpoint) — full PL rebuild required.'
        : xdcChanged
        ? 'XDC constraints changed (no project checkpoint) — full PL rebuild required.'
        : 'Cached artifacts missing — full PL rebuild required.';
    }
  }

  let sdkStale = false;
  let sdkReason = hasElf ? 'SDK firmware matches current PS sources.' : 'SDK firmware not built yet.';
  if (hasElf && prevVitis?.succeeded) {
    const xsaMtime = activeXsa ? fs.statSync(activeXsa).mtimeMs : 0;
    if (plan !== 'cached' && plan !== 'none') {
      sdkStale = true;
      sdkReason = 'PL hardware changed — rebuild PL bitstream, then rebuild SDK.';
    } else if (prevVitis.psHash !== hashes.psHash) {
      sdkStale = true;
      changedParts.push('ps');
      sdkReason = 'PS parameters, FreeRTOS driver, or C source changed — rebuild C/C++ SDK.';
    } else if (xsaMtime > prevVitis.xsaMtime + 500) {
      sdkStale = true;
      sdkReason = 'Hardware XSA is newer than ebaz_freertos.elf — rebuild C/C++ SDK.';
    }
  } else if (hasElf && prevCache?.succeeded && prevCache.hwHash !== hashes.hwHash) {
    sdkStale = true;
    sdkReason = 'PL hardware changed since last SDK build.';
  } else if (prevVitis?.succeeded && prevVitis.psHash !== hashes.psHash) {
    changedParts.push('ps');
    sdkStale = true;
    sdkReason = 'PS sources changed — rebuild C/C++ SDK.';
  }

  const xsaSha256 = activeXsa ? sha256File(activeXsa) : null;
  if (hasElf && prevVitis?.succeeded && !sdkStale) {
    if (prevVitis.xsaSha256 && xsaSha256 && prevVitis.xsaSha256 !== xsaSha256) {
      sdkStale = true;
      sdkReason = 'Hardware XSA content hash changed since last SDK build — rebuild C/C++ SDK.';
    }
  }

  return {
    plan,
    reason,
    changedParts,
    hasBit,
    hasXsa,
    hasLtx,
    hasElf,
    sdkStale,
    sdkReason,
    lastHwBuildAt: prevCache?.succeeded ? prevCache.updatedAt : null,
    bitUpdatedAt,
    xsaUpdatedAt,
    elfUpdatedAt,
    xsaSha256Short: xsaSha256 ? xsaSha256.slice(0, 12) : null,
  };
}

function writeIncrementalVivadoTcl(
  scriptPath: string,
  projSafe: string,
  forceSynth: boolean,
  forceImpl: boolean
) {
  const script = `# ==============================================================================
# ZYNQ Programmable Studio — Incremental Vivado Rebuild Script
# Reuses existing vivado_proj, cached OOC IP .dcp runs, synth_1 (if unchanged),
# and build/last_routed.dcp for fast incremental place & route.
# ==============================================================================

set proj_name "${projSafe}"
set_param general.maxThreads 4
set threads_tcl [open "./vivado_threads.tcl" w]
puts $threads_tcl "set_param general.maxThreads 4"
close $threads_tcl

open_project "./vivado_proj/\${proj_name}.xpr"
set_property STEPS.SYNTH_DESIGN.TCL.PRE [file normalize ./vivado_threads.tcl] [get_runs synth_1]
set_property STEPS.OPT_DESIGN.TCL.PRE [file normalize ./vivado_threads.tcl] [get_runs impl_1]
catch { set_property AUTO_INCREMENTAL_CHECKPOINT 1 [get_runs synth_1] }
catch { set_property AUTO_INCREMENTAL_CHECKPOINT 1 [get_runs impl_1] }
update_compile_order -fileset sources_1

set need_synth ${forceSynth ? 1 : 0}
set synth_prog [get_property PROGRESS [get_runs synth_1]]
set synth_refresh [get_property NEEDS_REFRESH [get_runs synth_1]]
if {$synth_prog ne "100%" || $synth_refresh} {
    set need_synth 1
}

set routed_dcp "./vivado_proj/\${proj_name}.runs/impl_1/design_1_wrapper_routed.dcp"
set saved_dcp "./build/last_routed.dcp"
if {[file exists $routed_dcp]} {
    catch { file copy -force $routed_dcp $saved_dcp }
}

if {$need_synth} {
    puts "INFO: (INCR) Re-running synth_1 (keeping cached OOC IP checkpoints)..."
    if {$synth_prog ne "0%"} {
        catch { reset_run synth_1 }
    }
    launch_runs synth_1 -jobs 4
    wait_on_run synth_1
    if {[get_property PROGRESS [get_runs synth_1]] != "100%"} {
        error "Vivado synth_1 did not complete (status: [get_property STATUS [get_runs synth_1]])."
    }
} else {
    puts "INFO: (INCR) Skipping synth_1 (already 100% and RTL unchanged)."
}

set need_impl ${forceImpl ? 1 : 0}
set impl_prog [get_property PROGRESS [get_runs impl_1]]
set impl_refresh [get_property NEEDS_REFRESH [get_runs impl_1]]
set gen_bit "./vivado_proj/\${proj_name}.runs/impl_1/design_1_wrapper.bit"
if {$need_synth || $impl_prog ne "100%" || $impl_refresh || ![file exists $gen_bit]} {
    set need_impl 1
}

if {$need_impl} {
    puts "INFO: (INCR) Re-running impl_1 -> write_bitstream..."
    if {$impl_prog ne "0%"} {
        catch { reset_run impl_1 }
    }
    if {[file exists $saved_dcp]} {
        puts "INFO: (INCR) Using incremental routed checkpoint: $saved_dcp"
        catch { set_property INCREMENTAL_CHECKPOINT [file normalize $saved_dcp] [get_runs impl_1] }
    }
    launch_runs impl_1 -to_step write_bitstream -jobs 4
    wait_on_run impl_1
    if {[get_property PROGRESS [get_runs impl_1]] != "100%"} {
        error "Vivado impl_1/write_bitstream did not complete (status: [get_property STATUS [get_runs impl_1]])."
    }
} else {
    puts "INFO: (INCR) Skipping impl_1 (already 100% and constraints unchanged)."
}

if {![file exists $gen_bit]} {
    error "Bitstream missing after impl_1: $gen_bit"
}

file mkdir ./build
catch { file delete -force ./build/${projSafe}.bit }
catch { file delete -force ./build/${projSafe}.xsa }
catch { file delete -force ./build/${projSafe}.ltx }
if {[file exists $routed_dcp]} {
    catch { file copy -force $routed_dcp $saved_dcp }
}
file copy -force $gen_bit ./build/${projSafe}.bit
write_hw_platform -fixed -include_bit -force -file ./build/${projSafe}.xsa
set gen_ltx "./vivado_proj/\${proj_name}.runs/impl_1/design_1_wrapper.ltx"
if {[file exists $gen_ltx]} {
    catch { file copy -force $gen_ltx ./build/${projSafe}.ltx }
} else {
    catch {
        open_run impl_1
        if {[llength [get_debug_cores -quiet]] > 0} {
            write_debug_probes -force ./build/${projSafe}.ltx
        }
    }
}
puts "ZYNQ Programmable Studio: Incremental Bitstream ./build/${projSafe}.bit and XSA exported successfully."
`;
  fs.writeFileSync(scriptPath, script, 'utf8');
}

export async function runRealVivadoBuild(
  buildId: number,
  projectId: number,
  options: { forceRebuild?: boolean } = {}
) {
  const forceRebuild = Boolean(options.forceRebuild);
  const startedAt = Date.now();
  const loaded = loadProjectBundleInput(projectId);
  if (!loaded) return;

  const { project, nodes, edges, pins } = loaded;
  const projSafe = project.name.replace(/[^a-zA-Z0-9_]/g, '_');
  const { artifactDir, bundle } = writeWorkspaceArtifacts(projectId, project, nodes, edges, pins);
  const runLogFile = path.join(artifactDir, 'build', `run_${buildId}_vivado.log`);
  const { logLines, append, fail, succeed } = createBuildLogger(buildId, 'vivado', projectId, runLogFile);

  try {
    const status = getLocalToolchainStatus();
    append(`[PREFLIGHT] Build #${buildId} | Project #${projectId} (${project.name}) | Platform: ${status.platform}`);
    append(`[PREFLIGHT] Workspace cwd: ${artifactDir} (len=${artifactDir.length}) | Run log: ${runLogFile}`);
    if (/\s/.test(artifactDir)) {
      fail(
        startedAt,
        `Workspace path contains spaces: "${artifactDir}".`,
        'Xilinx Vivado/Vitis tools break on paths with spaces. Set ARTIFACTS_DIR=C:\\zynq_ws (Windows) or /tmp/zynq_ws (Linux) in .env and restart the server.'
      );
      return;
    }
    if (process.platform === 'win32' && artifactDir.length > 90) {
      append(`[WARN] Windows path length (${artifactDir.length}) is deep; if Vivado hits MAX_PATH errors, set ARTIFACTS_DIR=C:\\zynq_ws in .env.`);
    }
    append(`[PREFLIGHT] RTL Modules: ${bundle.verilogFiles.length} file(s) | Vivado bin: ${status.tools.vivado.path || 'NOT FOUND'}`);

    if (!status.tools.vivado.available || !status.tools.vivado.path) {
      fail(
        startedAt,
        'Xilinx Vivado executable was not found on this host.',
        process.platform === 'win32'
          ? 'Run "npm run setup:win" or set VIVADO_BIN=C:\\Xilinx\\Vivado\\2023.2\\bin\\vivado.bat in .env, or switch Mode to Mock Runner.'
          : 'Install Vivado locally and set VIVADO_BIN in .env, or switch Mode to Mock Runner.'
      );
      return;
    }

    const buildDir = path.join(artifactDir, 'build');
    const bitOut = path.join(buildDir, `${projSafe}.bit`);
    const xsaOut = path.join(buildDir, `${projSafe}.xsa`);
    const xprPath = path.join(artifactDir, 'vivado_proj', `${projSafe}.xpr`);
    const bdReadyPath = path.join(buildDir, '.bd_ready');
    const cachePath = path.join(buildDir, '.vivado_cache.json');
    const lastRoutedDcp = path.join(buildDir, 'last_routed.dcp');

    const hashes = computeVivadoInputHashes(
      bundle.vivadoTcl,
      bundle.xdc,
      bundle.verilogFiles,
      bundle.cCode,
      bundle.driverFiles,
      bundle.vitisTcl
    );
    let prevCache: VivadoCacheManifest | null = null;
    if (fs.existsSync(cachePath)) {
      try {
        prevCache = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as VivadoCacheManifest;
      } catch {
        prevCache = null;
      }
    }

    const schemaMatches = prevCache?.cacheVersion === VIVADO_CACHE_VERSION;

    // Tier 1: Exact hardware input match + artifacts exist -> instant reuse (skipped on forceRebuild)
    if (
      !forceRebuild &&
      prevCache?.succeeded &&
      schemaMatches &&
      prevCache.hwHash === hashes.hwHash &&
      fs.existsSync(bitOut) &&
      fs.existsSync(xsaOut)
    ) {
      append(`[CACHE] Hardware inputs unchanged (design_1.tcl, ebaz4205.xdc, rtl/*.v match last successful build).`);
      append(`[CACHE] Reusing ${projSafe}.bit (${describeFileStat(bitOut)}) & ${projSafe}.xsa (${describeFileStat(xsaOut)}).`);
      append(`[HINT] Use "Rebuild Bitstream (Full)" under the Deploy dropdown if you want to bypass cache.`);
      db.update(projects)
        .set({ status: 'bitstream_ready', updatedAt: new Date().toISOString() })
        .where(eq(projects.id, projectId))
        .run();
      succeed(startedAt, `build/${projSafe}.bit, build/${projSafe}.xsa (cached)`);
      return;
    }

    // Tier 2: Same Block Design + existing vivado_proj with .bd_ready -> incremental rebuild
    // Reuses all cached OOC IP .dcp runs, skips synth_1 if RTL unchanged, and uses last_routed.dcp for impl_1.
    const canIncremental =
      !forceRebuild &&
      schemaMatches &&
      prevCache?.bdHash === hashes.bdHash &&
      fs.existsSync(xprPath) &&
      fs.existsSync(bdReadyPath);

    let scriptToRun = 'design_1.tcl';
    if (canIncremental) {
      const rtlChanged = prevCache!.rtlHash !== hashes.rtlHash;
      const xdcChanged = prevCache!.xdcHash !== hashes.xdcHash;
      writeIncrementalVivadoTcl(
        path.join(artifactDir, 'vivado_incremental.tcl'),
        projSafe,
        rtlChanged,
        xdcChanged
      );
      scriptToRun = 'vivado_incremental.tcl';
      const stageNote = rtlChanged
        ? 'RTL changed -> re-running Synth + P&R + Bitstream (keeping OOC IP checkpoints)'
        : xdcChanged
        ? 'XDC constraints changed -> skipping Synth, re-running P&R + Bitstream'
        : 'Artifact missing -> re-running P&R + Bitstream';
      append(`[CACHE] Incremental mode: ${stageNote}.`);
    } else {
      const reasons: string[] = [];
      if (forceRebuild) reasons.push('forceRebuild requested');
      else if (!prevCache) reasons.push('no prior cache');
      else {
        if (!schemaMatches) reasons.push('cache schema updated');
        if (prevCache.bdHash !== hashes.bdHash) reasons.push('Block Design/parameters changed');
        if (!fs.existsSync(xprPath) || !fs.existsSync(bdReadyPath)) reasons.push('missing vivado_proj checkpoint');
      }
      append(`[CACHE] Full build mode (${reasons.join(', ') || 'clean rebuild'}): wiping stale artifacts and running design_1.tcl from scratch.`);
      wipeStaleVivadoOutputs(artifactDir, projSafe, append, true);
      fs.writeFileSync(
        cachePath,
        JSON.stringify(
          {
            cacheVersion: VIVADO_CACHE_VERSION,
            hwHash: hashes.hwHash,
            bdHash: hashes.bdHash,
            rtlHash: hashes.rtlHash,
            xdcHash: hashes.xdcHash,
            succeeded: false,
            updatedAt: new Date().toISOString(),
          } satisfies VivadoCacheManifest,
          null,
          2
        ),
        'utf8'
      );
    }

    const vivadoLogFlag = path.join('build', `vivado_native_${buildId}.log`);
    append(`[EXEC] ${status.tools.vivado.path} -mode batch -nojournal -log ${vivadoLogFlag} -source ${scriptToRun}`);
    const exitCode = await runSpawnedCommand(
      status.tools.vivado.path,
      ['-mode', 'batch', '-nojournal', '-log', vivadoLogFlag, '-source', scriptToRun],
      artifactDir,
      append,
      45 * 60 * 1000 * 2
    );

    if (exitCode !== 0) {
      const implRunme = path.join(artifactDir, 'vivado_proj', `${projSafe}.runs`, 'impl_1', 'runme.log');
      fail(
        startedAt,
        `Vivado exited with code ${exitCode}. Inspect native Vivado log at ${path.join(artifactDir, vivadoLogFlag)} (and ${implRunme}).`,
        classifyXilinxFailureHint('vivado', logLines)
      );
      return;
    }

    const ltxOut = path.join(buildDir, `${projSafe}.ltx`);
    const bitSha = sha256File(bitOut);
    const xsaSha = sha256File(xsaOut);
    append(`[POSTFLIGHT] ${projSafe}.bit: ${describeFileStat(bitOut)} | sha256=${bitSha ? bitSha.slice(0, 12) : 'n/a'}`);
    append(`[POSTFLIGHT] ${projSafe}.xsa: ${describeFileStat(xsaOut)} | sha256=${xsaSha ? xsaSha.slice(0, 12) : 'n/a'}`);
    if (fs.existsSync(ltxOut)) {
      append(`[POSTFLIGHT] ${projSafe}.ltx: ${describeFileStat(ltxOut)} (ILA probes ready)`);
    }

    if (!fs.existsSync(bitOut) || !fs.existsSync(xsaOut)) {
      fail(
        startedAt,
        `Vivado returned exit 0, but expected artifacts (.bit / .xsa) are missing in ${buildDir}.`
      );
      return;
    }

    fs.writeFileSync(
      cachePath,
      JSON.stringify(
        {
          cacheVersion: VIVADO_CACHE_VERSION,
          hwHash: hashes.hwHash,
          bdHash: hashes.bdHash,
          rtlHash: hashes.rtlHash,
          xdcHash: hashes.xdcHash,
          xsaSha256: xsaSha || undefined,
          succeeded: true,
          updatedAt: new Date().toISOString(),
        } satisfies VivadoCacheManifest,
        null,
        2
      ),
      'utf8'
    );

    db.update(projects)
      .set({ status: 'bitstream_ready', updatedAt: new Date().toISOString() })
      .where(eq(projects.id, projectId))
      .run();

    succeed(startedAt, `build/${projSafe}.bit, build/${projSafe}.xsa`);
  } catch (err) {
    fail(startedAt, `Real Vivado build crashed: ${(err as Error).message}`);
  }
}

export async function runRealVitisBuild(buildId: number, projectId: number) {
  const startedAt = Date.now();
  const loaded = loadProjectBundleInput(projectId);
  if (!loaded) return;

  const { project, nodes, edges, pins } = loaded;
  const projSafe = project.name.replace(/[^a-zA-Z0-9_]/g, '_');
  const { artifactDir, bundle } = writeWorkspaceArtifacts(projectId, project, nodes, edges, pins);
  const runLogFile = path.join(artifactDir, 'build', `run_${buildId}_vitis.log`);
  const { logLines, append, fail, succeed } = createBuildLogger(buildId, 'vitis', projectId, runLogFile);

  try {
    const status = getLocalToolchainStatus();
    const xsaFile = path.join(artifactDir, 'build', `${projSafe}.xsa`);

    append(`[PREFLIGHT] Build #${buildId} | Project #${projectId} (${project.name}) | Platform: ${status.platform}`);
    append(`[PREFLIGHT] Workspace cwd: ${artifactDir} (len=${artifactDir.length}) | Run log: ${runLogFile}`);
    if (/\s/.test(artifactDir)) {
      fail(
        startedAt,
        `Workspace path contains spaces: "${artifactDir}".`,
        'Vitis XSCT / GNU Make fails when the workspace path contains spaces. Set ARTIFACTS_DIR=C:\\zynq_ws (Windows) or /tmp/zynq_ws (Linux) in .env.'
      );
      return;
    }
    if (process.platform === 'win32' && artifactDir.length > 90) {
      append(`[WARN] Windows path length (${artifactDir.length}) is deep; Vitis platform/BSP builds often fail above 260 chars. Consider ARTIFACTS_DIR=C:\\zynq_ws in .env.`);
    }
    append(`[PREFLIGHT] xsct: ${status.tools.xsct.path || 'NOT FOUND'} | bootgen: ${status.tools.bootgen.path || 'optional/missing'}`);
    append(`[PREFLIGHT] Input XSA (${projSafe}.xsa): ${describeFileStat(xsaFile)}`);

    if (!status.tools.xsct.available || !status.tools.xsct.path) {
      fail(
        startedAt,
        status.tools.xsct.warning || `Xilinx Vitis XSCT CLI ('xsct') was not found on this host.`,
        process.platform === 'win32'
          ? 'Run "npm run setup:win" or set XSCT_BIN=C:\\Xilinx\\Vitis\\2023.2\\bin\\xsct.bat in .env.'
          : 'Source <Xilinx>/Vitis/2023.2/settings64.sh or set XSCT_BIN in .env.'
      );
      return;
    }

    if (!fs.existsSync(xsaFile)) {
      fail(
        startedAt,
        `Hardware handoff archive missing: ${xsaFile}`,
        'Run "Vivado Bitstream" first in Real CLI mode so design_1.tcl exports build/<project>.xsa.'
      );
      return;
    }

    const findBspArtifacts = (): { includeDir: string; libDir: string; libs: string[] } | null => {
      const candidateBases = [
        path.join(
          artifactDir,
          'vitis_ws',
          'ebaz4205_hw',
          'export',
          'ebaz4205_hw',
          'sw',
          'ebaz4205_hw',
          'freertos10_xilinx_domain',
          'bsplib'
        ),
        path.join(
          artifactDir,
          'vitis_ws',
          'ebaz4205_hw',
          'ps7_cortexa9_0',
          'freertos10_xilinx_domain',
          'bsp',
          'ps7_cortexa9_0'
        ),
        path.join(
          artifactDir,
          'vitis_ws',
          'ebaz4205_hw',
          'export',
          'ebaz4205_hw',
          'sw',
          'ebaz4205_hw',
          'freertos10_xilinx_domain',
          'bspinclude'
        ),
      ];

      let includeDir = '';
      let libDir = '';
      for (const base of candidateBases) {
        if (fs.existsSync(path.join(base, 'include', 'xparameters.h')) && !includeDir) {
          includeDir = path.join(base, 'include');
        }
        if (fs.existsSync(path.join(base, 'xparameters.h')) && !includeDir) {
          includeDir = base;
        }
        if (
          fs.existsSync(path.join(base, 'lib', 'libxil.a')) &&
          fs.existsSync(path.join(base, 'lib', 'libfreertos.a')) &&
          !libDir
        ) {
          libDir = path.join(base, 'lib');
        }
      }

      if (!includeDir || !libDir) {
        // Fallback bounded recursive search inside vitis_ws/ebaz4205_hw
        const hwRoot = path.join(artifactDir, 'vitis_ws', 'ebaz4205_hw');
        if (fs.existsSync(hwRoot)) {
          const walk = (dir: string, depth: number) => {
            if (depth > 8 || (includeDir && libDir)) return;
            let entries: fs.Dirent[] = [];
            try {
              entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch {
              return;
            }
            for (const entry of entries) {
              if (!entry.isDirectory()) continue;
              const full = path.join(dir, entry.name);
              if (
                !includeDir &&
                entry.name === 'include' &&
                fs.existsSync(path.join(full, 'xparameters.h')) &&
                fs.existsSync(path.join(full, 'FreeRTOS.h'))
              ) {
                includeDir = full;
              }
              if (
                !libDir &&
                entry.name === 'lib' &&
                fs.existsSync(path.join(full, 'libxil.a')) &&
                fs.existsSync(path.join(full, 'libfreertos.a'))
              ) {
                libDir = full;
              }
              walk(full, depth + 1);
            }
          };
          walk(hwRoot, 0);
        }
      }

      if (!includeDir || !libDir) return null;
      const libs = ['xil', 'freertos'];
      for (const optLib of ['lwip4', 'lwip220', 'lwip211', 'xilffs']) {
        if (fs.existsSync(path.join(libDir, `lib${optLib}.a`))) {
          libs.push(optLib);
        }
      }
      try {
        for (const entry of fs.readdirSync(libDir)) {
          const match = /^lib(lwip[^./\\]+)\.a$/i.exec(entry);
          if (match && !libs.includes(match[1]) && match[1].toLowerCase() !== 'lwip6') {
            libs.push(match[1]);
          }
        }
      } catch {
        // ignore optional directory scan errors
      }
      return { includeDir, libDir, libs };
    };

    const xsaStat = fs.statSync(xsaFile);
    const xsaMtime = xsaStat.mtimeMs;
    const xsaSha256 = sha256File(xsaFile) || '';
    const bspMetaPath = path.join(artifactDir, 'build', '.vitis_bsp_meta.json');
    const vitisTclHash = sha256Text(normalizeTextForHash(bundle.vitisTcl));
    let prevBspMeta: VitisBspMeta | null = null;
    if (fs.existsSync(bspMetaPath)) {
      try {
        prevBspMeta = JSON.parse(fs.readFileSync(bspMetaPath, 'utf8')) as VitisBspMeta;
      } catch {
        prevBspMeta = null;
      }
    }
    const bspConfigMatches =
      prevBspMeta !== null &&
      prevBspMeta.vitisTclHash === vitisTclHash &&
      Boolean(xsaSha256) &&
      prevBspMeta.xsaSha256 === xsaSha256;

    append(`[BSP] Input XSA sha256=${xsaSha256 ? xsaSha256.slice(0, 12) : 'n/a'} size=${xsaStat.size} mtime=${xsaStat.mtime.toISOString()}`);

    let bsp = findBspArtifacts();
    const bspFresh =
      Boolean(bsp) &&
      bspConfigMatches &&
      fs.statSync(path.join(bsp!.libDir, 'libxil.a')).mtimeMs >= xsaMtime &&
      fs.statSync(path.join(bsp!.libDir, 'libfreertos.a')).mtimeMs >= xsaMtime;

    if (bspFresh && bsp) {
      append(`[BSP] Reusing verified FreeRTOS BSP (XSA sha256 + vitis_build.tcl match, include: ${bsp.includeDir})`);
    } else {
      if (bsp && !bspConfigMatches) {
        const why = !prevBspMeta
          ? 'missing .vitis_bsp_meta.json'
          : prevBspMeta.xsaSha256 !== xsaSha256
          ? `XSA hash changed (${prevBspMeta.xsaSha256?.slice(0, 12)} -> ${xsaSha256.slice(0, 12)})`
          : 'vitis_build.tcl changed';
        append(`[BSP] Regenerating FreeRTOS BSP cleanly (${why})...`);
      }
      const wsDir = path.join(artifactDir, 'vitis_ws');
      if (fs.existsSync(wsDir)) {
        try {
          fs.rmSync(wsDir, { recursive: true, force: true });
          append(`[CLEAN] Wiped stale vitis_ws/ before BSP regeneration`);
        } catch (err) {
          append(`[WARN] Could not wipe vitis_ws/: ${(err as Error).message}`);
        }
      }
      const staleFsbl = path.join(artifactDir, 'build', 'fsbl.elf');
      if (fs.existsSync(staleFsbl)) {
        try { fs.unlinkSync(staleFsbl); } catch { /* ignore */ }
      }
      append(`[EXEC] ${status.tools.xsct.path} vitis_build.tcl (generating FreeRTOS BSP...)`);
      const exitCode = await runSpawnedCommand(
        status.tools.xsct.path,
        ['vitis_build.tcl'],
        artifactDir,
        append,
        10 * 60 * 1000
      );

      if (exitCode !== 0) {
        fail(
          startedAt,
          `XSCT BSP generation exited with code ${exitCode}. See complete trace above or ${runLogFile}.`,
          classifyXilinxFailureHint('vitis', logLines)
        );
        return;
      }

      bsp = findBspArtifacts();
      if (!bsp) {
        fail(
          startedAt,
          'XSCT exited 0, but compiled FreeRTOS BSP (libxil.a, libfreertos.a, xparameters.h) was not found under vitis_ws/.'
        );
        return;
      }
      try {
        fs.writeFileSync(
          bspMetaPath,
          JSON.stringify(
            {
              vitisTclHash,
              xsaSha256,
              xsaSize: xsaStat.size,
              xsaMtime,
              updatedAt: new Date().toISOString(),
            } satisfies VitisBspMeta,
            null,
            2
          ),
          'utf8'
        );
      } catch {
        // ignore optional meta write error
      }
      append(`[BSP] Ready: include=${bsp.includeDir} | lib=${bsp.libDir} | libs=${bsp.libs.join(',')}`);
    }

    if (!status.tools.armGcc.available || !status.tools.armGcc.path) {
      fail(
        startedAt,
        'Xilinx Vitis arm-none-eabi-gcc was not found on this host.',
        'Re-run scripts/install.ps1 (or set ARM_GCC_BIN in .env to Vitis\\gnu\\aarch32\\nt\\gcc-arm-none-eabi\\bin\\arm-none-eabi-gcc.exe).'
      );
      return;
    }

    // Collect all generated C sources in src/ and src/drivers/
    const srcRoot = path.join(artifactDir, 'src');
    const cSources: string[] = [];
    const collectC = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) collectC(full);
        else if (ent.isFile() && ent.name.endsWith('.c')) cSources.push(full);
      }
    };
    collectC(srcRoot);
    if (cSources.length === 0) {
      fail(startedAt, `No C source files found in ${srcRoot}`);
      return;
    }

    // Standard Xilinx Zynq-7010 (EBAZ4205, 256MB DDR3) FreeRTOS linker script
    const buildDir = path.join(artifactDir, 'build');
    fs.mkdirSync(buildDir, { recursive: true });
    const lscriptPath = path.join(buildDir, 'lscript.ld');
    fs.writeFileSync(
      lscriptPath,
      `_STACK_SIZE = 0x2000;
_HEAP_SIZE = 0x80000;
_ABORT_STACK_SIZE = 1024;
_SUPERVISOR_STACK_SIZE = 2048;
_IRQ_STACK_SIZE = 1024;
_FIQ_STACK_SIZE = 1024;
_UNDEF_STACK_SIZE = 1024;

MEMORY
{
   ps7_ddr_0 : ORIGIN = 0x100000, LENGTH = 0x0FF00000
   ps7_ram_0 : ORIGIN = 0x0, LENGTH = 0x30000
   ps7_ram_1 : ORIGIN = 0xFFFF0000, LENGTH = 0xFE00
}

ENTRY(_vector_table)

SECTIONS
{
.text : {
   KEEP (*(.vectors))
   *(.boot)
   *(.text)
   *(.text.*)
   *(.gnu.linkonce.t.*)
   *(.plt)
   *(.gnu_warning)
   *(.gcc_execpt_table)
   *(.glue_7)
   *(.glue_7t)
   *(.vfp11_veneer)
   *(.ARM.extab)
   *(.gnu.linkonce.armextab.*)
} > ps7_ddr_0

.init : { KEEP (*(.init)) } > ps7_ddr_0
.fini : { KEEP (*(.fini)) } > ps7_ddr_0

.rodata : {
   __rodata_start = .;
   *(.rodata)
   *(.rodata.*)
   *(.gnu.linkonce.r.*)
   __rodata_end = .;
} > ps7_ddr_0

.rodata1 : {
   __rodata1_start = .;
   *(.rodata1)
   *(.rodata1.*)
   __rodata1_end = .;
} > ps7_ddr_0

.sdata2 : {
   __sdata2_start = .;
   *(.sdata2)
   *(.sdata2.*)
   *(.gnu.linkonce.s2.*)
   __sdata2_end = .;
} > ps7_ddr_0

.sbss2 : {
   __sbss2_start = .;
   *(.sbss2)
   *(.sbss2.*)
   *(.gnu.linkonce.sb2.*)
   __sbss2_end = .;
} > ps7_ddr_0

.data : {
   __data_start = .;
   *(.data)
   *(.data.*)
   *(.gnu.linkonce.d.*)
   *(.jcr)
   *(.got)
   *(.got.plt)
   __data_end = .;
} > ps7_ddr_0

.data1 : {
   __data1_start = .;
   *(.data1)
   *(.data1.*)
   __data1_end = .;
} > ps7_ddr_0

.got : { *(.got) } > ps7_ddr_0
.ctors : {
   __CTOR_LIST__ = .;
   ___CTORS_LIST___ = .;
   KEEP (*crtbegin.o(.ctors))
   KEEP (*(EXCLUDE_FILE(*crtend.o) .ctors))
   KEEP (*(SORT(.ctors.*)))
   KEEP (*(.ctors))
   __CTOR_END__ = .;
   ___CTORS_END___ = .;
} > ps7_ddr_0
.dtors : {
   __DTOR_LIST__ = .;
   ___DTORS_LIST___ = .;
   KEEP (*crtbegin.o(.dtors))
   KEEP (*(EXCLUDE_FILE(*crtend.o) .dtors))
   KEEP (*(SORT(.dtors.*)))
   KEEP (*(.dtors))
   __DTOR_END__ = .;
   ___DTORS_END___ = .;
} > ps7_ddr_0
.fixup : { __fixup_start = .; *(.fixup) __fixup_end = .; } > ps7_ddr_0
.eh_frame : { *(.eh_frame) } > ps7_ddr_0
.eh_framehdr : { __eh_framehdr_start = .; *(.eh_framehdr) __eh_framehdr_end = .; } > ps7_ddr_0
.gcc_except_table : { *(.gcc_except_table) } > ps7_ddr_0

.mmu_tbl (ALIGN(16384)) : {
   __mmu_tbl_start = .;
   *(.mmu_tbl)
   __mmu_tbl_end = .;
} > ps7_ddr_0

.ARM.exidx : {
   __exidx_start = .;
   *(.ARM.exidx*)
   *(.gnu.linkonce.armexidx.*)
   __exidx_end = .;
} > ps7_ddr_0

.preinit_array : {
   __preinit_array_start = .;
   KEEP (*(SORT(.preinit_array.*)))
   KEEP (*(.preinit_array))
   __preinit_array_end = .;
} > ps7_ddr_0

.init_array : {
   __init_array_start = .;
   KEEP (*(SORT(.init_array.*)))
   KEEP (*(.init_array))
   __init_array_end = .;
} > ps7_ddr_0

.fini_array : {
   __fini_array_start = .;
   KEEP (*(SORT(.fini_array.*)))
   KEEP (*(.fini_array))
   __fini_array_end = .;
} > ps7_ddr_0

.drvcfg_sec : {
   . = ALIGN(8);
   __drvcfgsecdata_start = .;
   KEEP (*(.drvcfg_sec))
   __drvcfgsecdata_end = .;
   __drvcfgsecdata_size = __drvcfgsecdata_end - __drvcfgsecdata_start;
} > ps7_ddr_0

.sdata : {
   __sdata_start = .;
   *(.sdata)
   *(.sdata.*)
   *(.gnu.linkonce.s.*)
   __sdata_end = .;
} > ps7_ddr_0

.sbss (NOLOAD) : {
   __sbss_start = .;
   *(.sbss)
   *(.sbss.*)
   *(.gnu.linkonce.sb.*)
   __sbss_end = .;
} > ps7_ddr_0

.bss (NOLOAD) : {
   __bss_start = .;
   __bss_start__ = .;
   *(.bss)
   *(.bss.*)
   *(.gnu.linkonce.b.*)
   *(COMMON)
   __bss_end = .;
   __bss_end__ = .;
} > ps7_ddr_0

_SDA_BASE_ = __sdata_start + ((__sbss_end - __sdata_start) / 2 );
_SDA2_BASE_ = __sdata2_start + ((__sbss2_end - __sdata2_start) / 2 );

.heap (NOLOAD) : {
   . = ALIGN(16);
   _heap = .;
   HeapBase = .;
   _heap_start = .;
   . += _HEAP_SIZE;
   _heap_end = .;
   HeapLimit = .;
} > ps7_ddr_0

.stack (NOLOAD) : {
   . = ALIGN(16);
   _stack_end = .;
   . += _STACK_SIZE;
   _stack = .;
   __stack = _stack;
   . = ALIGN(16);
   _irq_stack_end = .;
   . += _IRQ_STACK_SIZE;
   __irq_stack = .;
   _supervisor_stack_end = .;
   . += _SUPERVISOR_STACK_SIZE;
   __supervisor_stack = .;
   _abort_stack_end = .;
   . += _ABORT_STACK_SIZE;
   __abort_stack = .;
   _fiq_stack_end = .;
   . += _FIQ_STACK_SIZE;
   __fiq_stack = .;
   _undef_stack_end = .;
   . += _UNDEF_STACK_SIZE;
   __undef_stack = .;
} > ps7_ddr_0

_end = .;
end = .;
}
`,
      'utf8'
    );

    const elfOut = path.join(buildDir, 'ebaz_freertos.elf');
    const objDir = path.join(buildDir, 'obj');
    fs.rmSync(objDir, { recursive: true, force: true });
    fs.mkdirSync(objDir, { recursive: true });

    const objFiles: string[] = [];
    for (const srcFile of cSources) {
      const relName = path.relative(srcRoot, srcFile).replace(/[/\\]/g, '_').replace(/\.c$/, '.o');
      const objFile = path.join(objDir, relName);
      const ccArgs = [
        '-mcpu=cortex-a9',
        '-mfpu=vfpv3',
        '-mfloat-abi=hard',
        '-O2',
        '-g',
        '-Wall',
        '-ffunction-sections',
        '-fdata-sections',
        '-fno-tree-loop-distribute-patterns',
        `-I${bsp.includeDir}`,
        `-I${srcRoot}`,
        `-I${path.join(srcRoot, 'drivers')}`,
        '-c',
        srcFile,
        '-o',
        objFile,
      ];
      append(`[CC] ${path.relative(artifactDir, srcFile)}`);
      const ccCode = await runSpawnedCommand(
        status.tools.armGcc.path,
        ccArgs,
        artifactDir,
        append,
        60 * 1000
      );
      if (ccCode !== 0) {
        fail(
          startedAt,
          `arm-none-eabi-gcc failed compiling ${path.relative(artifactDir, srcFile)} (exit ${ccCode}).`
        );
        return;
      }
      objFiles.push(objFile);
    }

    // Provide safe weak _init/_fini stubs required by Newlib's __libc_init_array/__libc_fini_array
    // when linking with -nostartfiles (where crti.o/crtn.o are omitted in favor of libxil's crt0).
    const stubSrc = path.join(objDir, '_init_fini_stub.c');
    const stubObj = path.join(objDir, '_init_fini_stub.o');
    fs.writeFileSync(
      stubSrc,
      `__attribute__((weak)) void _init(void) {}\n__attribute__((weak)) void _fini(void) {}\n`,
      'utf8'
    );
    const stubCode = await runSpawnedCommand(
      status.tools.armGcc.path,
      [
        '-mcpu=cortex-a9',
        '-mfpu=vfpv3',
        '-mfloat-abi=hard',
        '-O2',
        '-ffunction-sections',
        '-c',
        stubSrc,
        '-o',
        stubObj,
      ],
      artifactDir,
      append,
      30 * 1000
    );
    if (stubCode !== 0) {
      fail(startedAt, `arm-none-eabi-gcc failed compiling _init_fini_stub.c (exit ${stubCode}).`);
      return;
    }
    objFiles.push(stubObj);

    const linkArgs = [
      '-mcpu=cortex-a9',
      '-mfpu=vfpv3',
      '-mfloat-abi=hard',
      '-nostartfiles',
      '-Wl,-u,_vector_table',
      '-Wl,--gc-sections',
      '-Wl,--build-id=none',
      `-Wl,-T,${lscriptPath}`,
      `-L${bsp.libDir}`,
      ...objFiles,
      '-Wl,--start-group',
      ...bsp.libs.map((l) => `-l${l}`),
      '-lgcc',
      '-lc',
      '-lm',
      '-Wl,--end-group',
      '-o',
      elfOut,
    ];
    append(`[LD] Linking build/ebaz_freertos.elf (${objFiles.length} object(s), libs: ${bsp.libs.join(', ')})`);
    const ldCode = await runSpawnedCommand(
      status.tools.armGcc.path,
      linkArgs,
      artifactDir,
      append,
      60 * 1000
    );
    if (ldCode !== 0) {
      fail(startedAt, `arm-none-eabi-gcc link failed (exit ${ldCode}). See diagnostics above.`);
      return;
    }

    append(`[POSTFLIGHT] ebaz_freertos.elf: ${describeFileStat(elfOut)}`);
    if (!fs.existsSync(elfOut)) {
      fail(startedAt, `Linker exited 0, but build/ebaz_freertos.elf was not produced.`);
      return;
    }

    let artifactPath = `build/ebaz_freertos.elf`;
    const bifPath = path.join(artifactDir, 'build', 'boot.bif');
    const fsblCandidate = path.join(
      artifactDir,
      'vitis_ws',
      'ebaz4205_hw',
      'export',
      'ebaz4205_hw',
      'sw',
      'ebaz4205_hw',
      'boot',
      'fsbl.elf'
    );
    const fsblPath = path.join(artifactDir, 'build', 'fsbl.elf');
    if (!fs.existsSync(fsblPath) && fs.existsSync(fsblCandidate)) {
      try {
        fs.copyFileSync(fsblCandidate, fsblPath);
      } catch {
        // ignore optional FSBL copy
      }
    }
    if (fs.existsSync(fsblPath)) {
      fs.writeFileSync(
        bifPath,
        `the_ROM_image:\n{\n  [bootloader] ./build/fsbl.elf\n  ./build/${projSafe}.bit\n  ./build/ebaz_freertos.elf\n}\n`,
        'utf8'
      );
    }
    const bootBinPath = path.join(artifactDir, 'build', 'BOOT.BIN');
    if (
      status.tools.bootgen.available &&
      status.tools.bootgen.path &&
      fs.existsSync(bifPath) &&
      fs.existsSync(fsblPath)
    ) {
      let bootgenSawError = false;
      const appendBootgen = (line: string) => {
        if (/ERROR:\s*BootGen|\[ERROR\]\s*:\s*BIF file/i.test(line)) {
          bootgenSawError = true;
        }
        append(line);
      };
      append(`[EXEC] ${status.tools.bootgen.path} -arch zynq -image ./build/boot.bif -o ./build/BOOT.BIN -w`);
      const bgCode = await runSpawnedCommand(
        status.tools.bootgen.path,
        ['-arch', 'zynq', '-image', './build/boot.bif', '-o', './build/BOOT.BIN', '-w'],
        artifactDir,
        appendBootgen
      );
      if (bgCode === 0 && !bootgenSawError && fs.existsSync(bootBinPath)) {
        append(`[POSTFLIGHT] BOOT.BIN: ${describeFileStat(bootBinPath)}`);
        artifactPath = `build/ebaz_freertos.elf, build/BOOT.BIN`;
      } else {
        append(
          `[WARN] bootgen failed (exit=${bgCode}, error=${bootgenSawError}); BOOT.BIN was not updated (JTAG deploy still works via ebaz_freertos.elf).`
        );
      }
    }

    try {
      const psHashes = computeVivadoInputHashes(
        bundle.vivadoTcl,
        bundle.xdc,
        bundle.verilogFiles,
        bundle.cCode,
        bundle.driverFiles,
        bundle.vitisTcl
      );
      fs.writeFileSync(
        path.join(artifactDir, 'build', '.vitis_cache.json'),
        JSON.stringify(
          {
            psHash: psHashes.psHash,
            hwHash: psHashes.hwHash,
            xsaMtime,
            xsaSha256,
            succeeded: true,
            updatedAt: new Date().toISOString(),
          } satisfies VitisCacheManifest,
          null,
          2
        ),
        'utf8'
      );
    } catch {
      // ignore optional cache manifest error
    }

    succeed(startedAt, artifactPath);
  } catch (err) {
    fail(startedAt, `Real Vitis/XSCT build crashed: ${(err as Error).message}`);
  }
}

export async function scanJtagProbes(
  hwServerUrl = 'tcp:127.0.0.1:3121'
): Promise<JtagProbeScanResponse> {
  const parsed = normalizeJtagServerUrls(hwServerUrl);
  if (!parsed.valid) {
    return {
      ok: false,
      hwServerUrl: hwServerUrl.trim(),
      probes: [],
      rawOutput: '',
      error: `Invalid Xilinx hw_server URL "${hwServerUrl}". Expected format like tcp:127.0.0.1:3121 or auto.`,
    };
  }

  const status = getLocalToolchainStatus();
  const lines: string[] = [];
  const tmpDir = path.join(getArtifactsBaseDir(), '_jtag_tmp');
  fs.mkdirSync(tmpDir, { recursive: true });

  // Always write Tcl script files (never pass inline Tcl via -eval to .bat on Windows cmd.exe)
  if (status.tools.xsct.available && status.tools.xsct.path) {
    const tmpTcl = path.join(tmpDir, `scan_${Date.now()}.tcl`);
    const connectLine = parsed.isAuto
      ? 'connect'
      : parsed.isLoopback
      ? `if {[catch {connect -url ${parsed.xsctUrl}} cerr]} { puts "Note: $cerr; starting local hw_server..."; connect }`
      : `connect -url ${parsed.xsctUrl}`;
    const tclBody = `${connectLine}\nputs [targets]\ndisconnect\n`;

    try {
      fs.writeFileSync(tmpTcl, tclBody, 'utf8');
      serverLog('INFO', 'JTAG_SCAN', `Running XSCT JTAG scan via ${tmpTcl}`, {
        bin: status.tools.xsct.path,
        url: parsed.xsctUrl,
      });

      const code = await runSpawnedCommand(
        status.tools.xsct.path,
        [tmpTcl],
        tmpDir,
        (l) => lines.push(l),
        12000
      );

      const rawOutput = lines.join('\n');
      const probes = lines.filter((l) =>
        /\b(APU|ARM|xc7z|arm_dap|Cortex|Digilent|Xilinx|JTAG|Platform)\b/i.test(l)
      );

      if (code === 124) {
        return {
          ok: false,
          hwServerUrl: parsed.xsctUrl,
          probes,
          rawOutput,
          error: `JTAG probe scan timed out waiting for hw_server (${parsed.xsctUrl}).`,
        };
      }

      return {
        ok: code === 0,
        hwServerUrl: parsed.xsctUrl,
        probes,
        rawOutput,
        error: code !== 0 ? `XSCT exited with code ${code}` : undefined,
      };
    } catch (err) {
      return {
        ok: false,
        hwServerUrl: parsed.xsctUrl,
        probes: [],
        rawOutput: lines.join('\n'),
        error: (err as Error).message,
      };
    } finally {
      try {
        if (fs.existsSync(tmpTcl)) fs.unlinkSync(tmpTcl);
      } catch {
        // ignore cleanup error
      }
    }
  }

  if (status.tools.vivado.available && status.tools.vivado.path) {
    const tmpTcl = path.join(tmpDir, `vivado_scan_${Date.now()}.tcl`);
    const vivadoScanTcl = `open_hw_manager
${
  parsed.isAuto
    ? 'connect_hw_server -allow_non_jtag'
    : parsed.isLoopback
    ? `if {[catch {connect_hw_server -url ${parsed.hwHostPort} -allow_non_jtag}]} { connect_hw_server -allow_non_jtag }`
    : `connect_hw_server -url ${parsed.hwHostPort} -allow_non_jtag`
}
set ts [get_hw_targets]
puts "HW_TARGETS: $ts"
if {[llength $ts] > 0} {
  open_hw_target [lindex $ts 0]
  puts "HW_DEVICES: [get_hw_devices]"
  catch {close_hw_target}
}
catch {disconnect_hw_server}
catch {close_hw_manager}
`;
    try {
      fs.writeFileSync(tmpTcl, vivadoScanTcl, 'utf8');
      serverLog('INFO', 'JTAG_SCAN', `Running Vivado JTAG scan via ${tmpTcl}`, {
        bin: status.tools.vivado.path,
        url: parsed.hwHostPort,
      });
      const code = await runSpawnedCommand(
        status.tools.vivado.path,
        ['-mode', 'batch', '-nojournal', '-nolog', '-source', tmpTcl],
        tmpDir,
        (l) => lines.push(l),
        16000
      );
      const rawOutput = lines.join('\n');
      const probes = lines.filter((l) => /HW_TARGETS:|HW_DEVICES:|xc7z|arm_dap/i.test(l));
      return {
        ok: code === 0,
        hwServerUrl: parsed.xsctUrl,
        probes,
        rawOutput,
        error:
          code === 124
            ? `Vivado JTAG scan timed out (${parsed.hwHostPort}).`
            : code !== 0
            ? `Vivado exited with code ${code}`
            : undefined,
      };
    } catch (err) {
      return {
        ok: false,
        hwServerUrl: parsed.xsctUrl,
        probes: [],
        rawOutput: lines.join('\n'),
        error: (err as Error).message,
      };
    } finally {
      try {
        if (fs.existsSync(tmpTcl)) fs.unlinkSync(tmpTcl);
      } catch {
        // ignore cleanup error
      }
    }
  }

  return {
    ok: false,
    hwServerUrl: parsed.xsctUrl,
    probes: [],
    rawOutput: '',
    error:
      'Neither Xilinx XSCT nor Vivado CLI was found on this machine. Install Vivado/Vitis or set XSCT_BIN / VIVADO_BIN to scan live JTAG Debug Probes.',
  };
}

export async function runRealFlashTarget(
  buildId: number,
  projectId: number,
  transport: 'jtag_pl' | 'jtag_all' | 'jtag' | 'ssh' | 'uart' | 'both' = 'jtag_all'
) {
  const startedAt = Date.now();
  const loaded = loadProjectBundleInput(projectId);
  if (!loaded) return;

  const { project, nodes, edges, pins } = loaded;
  const projSafe = project.name.replace(/[^a-zA-Z0-9_]/g, '_');
  const parsedJtag = normalizeJtagServerUrls(project.jtagServer);
  const { artifactDir } = writeWorkspaceArtifacts(projectId, project, nodes, edges, pins);
  const runLogFile = path.join(artifactDir, 'build', `run_${buildId}_flash_${transport}.log`);
  const { logLines, append, fail, succeed } = createBuildLogger(buildId, `flash:${transport}`, projectId, runLogFile);

  try {
    const status = getLocalToolchainStatus();
    const isJtagPlOnly = transport === 'jtag_pl';
    const isJtagFull = transport === 'jtag_all' || transport === 'jtag' || transport === 'both';

    const bitFile = path.join(artifactDir, 'build', `${projSafe}.bit`);
    const elfFile = path.join(artifactDir, 'build', 'ebaz_freertos.elf');
    const xsaFile = path.join(artifactDir, 'build', `${projSafe}.xsa`);

    append(`[PREFLIGHT] Flash #${buildId} | Transport: ${transport} | Platform: ${status.platform}`);
    append(`[PREFLIGHT] Workspace cwd: ${artifactDir} | Run log: ${runLogFile}`);
    append(`[PREFLIGHT] JTAG hw_server: ${parsedJtag.xsctUrl} | vivado: ${status.tools.vivado.path || 'missing'} | xsct: ${status.tools.xsct.path || 'missing'} | hw_server: ${status.tools.hwServer.path || 'missing'}`);
    append(`[PREFLIGHT] ${projSafe}.bit: ${describeFileStat(bitFile)} | ebaz_freertos.elf: ${describeFileStat(elfFile)} | .xsa: ${describeFileStat(xsaFile)}`);

    if ((isJtagPlOnly || isJtagFull) && !parsedJtag.valid) {
      fail(startedAt, `Invalid Xilinx JTAG hw_server URL: ${project.jtagServer}`);
      return;
    }

    if (!fs.existsSync(bitFile)) {
      fail(
        startedAt,
        `Missing PL bitstream (${bitFile}).`,
        'Run "Vivado Bitstream" or upload a .bit file via "Upload .bit/.hwh" first.'
      );
      return;
    }

    if (isJtagFull && !fs.existsSync(elfFile)) {
      fail(
        startedAt,
        `Missing FreeRTOS firmware ELF (${elfFile}).`,
        'Run "Build (C/C++ SDK)" first so Vitis builds build/ebaz_freertos.elf.'
      );
      return;
    }

    if (isJtagPlOnly) {
      if (status.tools.vivado.available && status.tools.vivado.path) {
        append(`[JTAG] Programming PL Bitstream via Vivado Hardware Manager Debug Probe (${parsedJtag.hwHostPort})...`);
        append(`[EXEC] ${status.tools.vivado.path} -mode batch -nojournal -nolog -source program_pl_jtag.tcl`);
        const code = await runSpawnedCommand(
          status.tools.vivado.path,
          ['-mode', 'batch', '-nojournal', '-nolog', '-source', 'program_pl_jtag.tcl'],
          artifactDir,
          append,
          180 * 1000
        );
        if (code !== 0) {
          fail(
            startedAt,
            `Vivado Hardware Manager JTAG programming failed (exit ${code}).`,
            classifyXilinxFailureHint('jtag', logLines) ||
              'Verify JTAG USB cable power, Digilent/Xilinx drivers, and click "Scan JTAG Probes" in Target & Flash Settings.'
          );
          return;
        }
      } else if (status.tools.xsct.available && status.tools.xsct.path) {
        // Never use inline -eval on Windows cmd.exe; write a clean temporary Tcl script file
        const tmpPlTcl = path.join(artifactDir, `_xsct_pl_${buildId}.tcl`);
        const connectCmd = parsedJtag.isAuto
          ? 'connect'
          : parsedJtag.isLoopback
          ? `if {[catch {connect -url ${parsedJtag.xsctUrl}}]} { connect }`
          : `connect -url ${parsedJtag.xsctUrl}`;
        const xsctScript = `${connectCmd}\ntargets -set -nocase -filter {name =~ "*APU*"}\nrst -system\nafter 500\nfpga -file ./build/${projSafe}.bit\ndisconnect\n`;

        try {
          fs.writeFileSync(tmpPlTcl, xsctScript, 'utf8');
          append(`[JTAG] Programming PL Bitstream via XSCT Debug Probe (${parsedJtag.xsctUrl})...`);
          append(`[EXEC] ${status.tools.xsct.path} ${path.basename(tmpPlTcl)}`);
          const code = await runSpawnedCommand(
            status.tools.xsct.path,
            [path.basename(tmpPlTcl)],
            artifactDir,
            append,
            180 * 1000
          );
          if (code !== 0) {
            fail(
              startedAt,
              `XSCT PL JTAG programming failed (exit ${code}). Check JTAG Debug Probe & hw_server.`,
              classifyXilinxFailureHint('jtag', logLines)
            );
            return;
          }
        } finally {
          try {
            if (fs.existsSync(tmpPlTcl)) fs.unlinkSync(tmpPlTcl);
          } catch {
            // ignore
          }
        }
      } else {
        fail(
          startedAt,
          'Neither Vivado nor XSCT was found on host.',
          'Xilinx JTAG Debug Probe requires Vivado Hardware Manager or Vitis XSCT + hw_server.'
        );
        return;
      }

      db.update(projects)
        .set({ status: 'bitstream_ready', updatedAt: new Date().toISOString() })
        .where(eq(projects.id, projectId))
        .run();
      succeed(startedAt, `build/${projSafe}.bit`);
      return;
    }

    if (isJtagFull) {
      if (!status.tools.xsct.available || !status.tools.xsct.path) {
        fail(
          startedAt,
          `Vitis JTAG deployment requires Xilinx 'xsct' + hw_server connected to Xilinx Debug Probe (${parsedJtag.xsctUrl}).`
        );
        return;
      }

      append(`[JTAG] Connecting to Xilinx Debug Probe via hw_server (${parsedJtag.xsctUrl})...`);
      append(`[EXEC] ${status.tools.xsct.path} flash_jtag.tcl`);
      const code = await runSpawnedCommand(
        status.tools.xsct.path,
        ['flash_jtag.tcl'],
        artifactDir,
        append,
        180 * 1000
      );
      if (code !== 0) {
        fail(
          startedAt,
          `JTAG deploy failed (exit ${code}).`,
          classifyXilinxFailureHint('jtag', logLines) ||
            'Check Xilinx JTAG Debug Probe cable, EBAZ4205 power, ps7_init.tcl / XSA existence, and hw_server.'
        );
        return;
      }
    } else if (transport === 'ssh') {
      if (!SAFE_SSH_HOST_RE.test(project.sshHost)) {
        throw new Error(`Invalid SSH host format: ${project.sshHost}`);
      }
      const scpPath = findInPath(['scp']).hit;
      if (!scpPath || !status.tools.ssh.path) {
        fail(startedAt, `'ssh'/'scp' binaries not found on host.`);
        return;
      }
      append(`[EXEC] scp build/${projSafe}.bit root@${project.sshHost}:/lib/firmware/`);
      const scpCode = await runSpawnedCommand(
        scpPath,
        ['-o', 'BatchMode=yes', `./build/${projSafe}.bit`, `root@${project.sshHost}:/lib/firmware/`],
        artifactDir,
        append
      );
      if (scpCode !== 0) {
        fail(startedAt, `SCP transfer failed (exit ${scpCode}).`);
        return;
      }
      append(`[EXEC] ssh root@${project.sshHost} fpga_manager load`);
      const sshCode = await runSpawnedCommand(
        status.tools.ssh.path,
        [
          '-o',
          'BatchMode=yes',
          `root@${project.sshHost}`,
          `echo ${projSafe}.bit > /sys/class/fpga_manager/fpga0/firmware`,
        ],
        artifactDir,
        append
      );
      if (sshCode !== 0) {
        fail(startedAt, `SSH fpga_manager command failed (exit ${sshCode}).`);
        return;
      }
    } else if (transport === 'uart') {
      if (!SAFE_UART_PORT_RE.test(project.uartPort)) {
        throw new Error(`Invalid UART port format: ${project.uartPort}`);
      }
      append(`[INFO] Use the Serial Client tab below to open ${project.uartPort} (115200 8N1) and view live Zynq PS UART1 output.`);
    }

    db.update(projects)
      .set({ status: 'deployed', updatedAt: new Date().toISOString() })
      .where(eq(projects.id, projectId))
      .run();

    succeed(startedAt, `build/${projSafe}.bit, build/ebaz_freertos.elf`);
  } catch (err) {
    fail(startedAt, `Real target deploy failed: ${(err as Error).message}`);
  }
}
