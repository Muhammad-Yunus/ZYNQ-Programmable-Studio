import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { buildRuns, pinMappings, projectGraphs, projects } from '../db/schema';
import type {
  PinMapping,
  ProjectRecord,
  SchematicEdge,
  SchematicNode,
  ToolchainBinaryInfo,
  ToolchainStatusResponse,
} from '../../src/shared/types';
import { buildBus } from './buildBus';
import { generateAllCode } from './codeGenerator';

const SAFE_SSH_HOST_RE = /^[a-zA-Z0-9._-]+$/;
const SAFE_UART_PORT_RE = /^(\/dev\/[a-zA-Z0-9._-]+|COM\d{1,3})$/i;

function findInPath(names: string[]): string | null {
  const isWin = process.platform === 'win32';
  const finder = isWin ? 'where' : 'which';
  for (const name of names) {
    try {
      const res = spawnSync(finder, [name], { encoding: 'utf8', shell: false });
      if (res.status === 0 && res.stdout) {
        const lines = res.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => Boolean(l) && fs.existsSync(l));
        if (lines.length === 0) continue;
        if (isWin) {
          const winExec = lines.find((l) => /\.(exe|bat|cmd)$/i.test(l));
          if (winExec) return winExec;
        }
        return lines[0];
      }
    } catch {
      // ignore missing finder
    }
  }
  return null;
}

function findInXilinxRoots(subDirs: string[], binName: string): string | null {
  const isWin = process.platform === 'win32';
  const ext = isWin ? '.bat' : '';
  const exeExt = isWin ? '.exe' : '';
  const roots = isWin
    ? ['C:\\Xilinx', 'D:\\Xilinx', 'E:\\Xilinx', 'C:\\AMD', 'D:\\AMD', 'E:\\AMD']
    : [
        '/tools/Xilinx',
        '/tools/xilinx',
        '/opt/Xilinx',
        '/opt/xilinx',
        '/tools/AMD',
        '/opt/AMD',
        '/usr/local/Xilinx',
        '/usr/local/xilinx',
        path.join(process.env.HOME || '/root', 'Xilinx'),
        path.join(process.env.HOME || '/root', 'AMD'),
      ];

  for (const envDir of [process.env.XILINX_VIVADO, process.env.XILINX_VITIS]) {
    if (envDir && fs.existsSync(envDir)) {
      roots.unshift(path.dirname(path.dirname(envDir)));
    }
  }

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

  for (const root of roots) {
    if (!fs.existsSync(root)) continue;

    // 1. Classic layout: <root>/<Product>/<version>/bin/<binName>
    for (const product of subDirs) {
      const prodDir = path.join(root, product);
      if (!fs.existsSync(prodDir)) continue;
      try {
        const versions = fs.readdirSync(prodDir).sort().reverse();
        for (const ver of versions) {
          const hit = tryBinDir(path.join(prodDir, ver, 'bin'));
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
          const hit = tryBinDir(path.join(root, ver, product, 'bin'));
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
  xilinxProducts: string[] = []
): ToolchainBinaryInfo {
  const envOverride = process.env[envKey]?.trim();
  let resolved: string | null = null;

  if (envOverride && fs.existsSync(envOverride)) {
    resolved = envOverride;
  } else {
    resolved = findInPath(cmdNames);
    if (!resolved && xilinxProducts.length > 0) {
      resolved = findInXilinxRoots(xilinxProducts, cmdNames[0]);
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
  };
}

export function getLocalToolchainStatus(): ToolchainStatusResponse {
  const vivado = probeBinary('vivado', 'VIVADO_BIN', ['vivado'], ['Vivado']);
  const xsct = probeBinary('xsct', 'XSCT_BIN', ['xsct'], ['Vitis', 'Vivado']);
  const vitis = probeBinary('vitis', 'VITIS_BIN', ['vitis'], ['Vitis']);
  const bootgen = probeBinary('bootgen', 'BOOTGEN_BIN', ['bootgen'], ['Vitis', 'Vivado']);
  const armGcc = probeBinary('arm-none-eabi-gcc', 'ARM_GCC_BIN', ['arm-none-eabi-gcc']);
  const ssh = probeBinary('ssh', 'SSH_BIN', ['ssh']);

  return {
    platform: `${process.platform}-${process.arch}`,
    readyForVivado: vivado.available,
    readyForVitis: xsct.available || vitis.available,
    readyForBootgen: bootgen.available,
    tools: {
      vivado,
      xsct,
      vitis,
      bootgen,
      armGcc,
      ssh,
    },
  };
}

export function writeWorkspaceArtifacts(
  projectId: number,
  project: ProjectRecord,
  nodes: SchematicNode[],
  edges: SchematicEdge[],
  pins: PinMapping[]
) {
  const artifactDir = path.resolve(process.cwd(), 'data', 'artifacts', String(projectId));
  const rtlDir = path.join(artifactDir, 'rtl');
  const srcDir = path.join(artifactDir, 'src');
  const buildDir = path.join(artifactDir, 'build');

  fs.mkdirSync(rtlDir, { recursive: true });
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(buildDir, { recursive: true });

  const bundle = generateAllCode(project, nodes, edges, pins);

  for (const vf of bundle.verilogFiles) {
    fs.writeFileSync(path.join(rtlDir, vf.filename), vf.content, 'utf8');
  }
  fs.writeFileSync(path.join(srcDir, bundle.cFilename), bundle.cCode, 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'design_1.tcl'), bundle.vivadoTcl, 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'ebaz4205.xdc'), bundle.xdc, 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'vitis_build.tcl'), bundle.vitisTcl, 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'flash_jtag.tcl'), bundle.flashJtagTcl, 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'Makefile'), bundle.makefile, 'utf8');

  return { artifactDir, bundle };
}

function runSpawnedCommand(
  binPath: string,
  args: string[],
  cwd: string,
  onLine: (line: string) => void
): Promise<number> {
  return new Promise((resolve, reject) => {
    const isWinBat = process.platform === 'win32' && /\.(bat|cmd)$/i.test(binPath);
    const cmd = isWinBat ? process.env.ComSpec || 'cmd.exe' : binPath;
    const cmdArgs = isWinBat ? ['/d', '/c', binPath, ...args] : args;

    const child = spawn(cmd, cmdArgs, {
      cwd,
      shell: false,
      env: process.env,
    });

    const flushBuffer = (chunk: Buffer, prefix = '') => {
      const text = chunk.toString('utf8');
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trimEnd();
        if (line.length > 0) onLine(prefix ? `${prefix}${line}` : line);
      }
    };

    child.stdout.on('data', (d: Buffer) => flushBuffer(d));
    child.stderr.on('data', (d: Buffer) => flushBuffer(d, '[STDERR] '));

    child.on('error', (err) => reject(err));
    child.on('close', (code) => resolve(code ?? 1));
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

function createBuildLogger(buildId: number) {
  const logLines: string[] = [];
  const append = (line: string) => {
    logLines.push(line);
    db.update(buildRuns)
      .set({ logsText: logLines.join('\n'), status: 'running' })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitLine(buildId, line);
  };
  return { logLines, append };
}

export async function runRealVivadoBuild(buildId: number, projectId: number) {
  const startedAt = Date.now();
  const loaded = loadProjectBundleInput(projectId);
  if (!loaded) return;

  const { project, nodes, edges, pins } = loaded;
  const projSafe = project.name.replace(/[^a-zA-Z0-9_]/g, '_');
  const { append, logLines } = createBuildLogger(buildId);

  try {
    const { artifactDir, bundle } = writeWorkspaceArtifacts(projectId, project, nodes, edges, pins);
    append(`[REAL CLI] Workspace prepared at ${artifactDir}`);
    append(`[RTL] Exported ${bundle.verilogFiles.length} Verilog module(s) -> rtl/*.v, design_1.tcl, ebaz4205.xdc`);

    const status = getLocalToolchainStatus();
    if (!status.tools.vivado.available || !status.tools.vivado.path) {
      append(`[ERROR] Xilinx Vivado executable was not found on this machine.`);
      append(`[HINT] Install Vivado locally and ensure 'vivado' is in PATH (or set VIVADO_BIN=/tools/Xilinx/Vivado/2023.2/bin/vivado), or switch Mode to Mock Runner in Target & Flash Settings.`);
      const durationMs = Date.now() - startedAt;
      db.update(buildRuns)
        .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
        .where(eq(buildRuns.id, buildId))
        .run();
      buildBus.emitComplete(buildId, 'failed', null, durationMs);
      return;
    }

    append(`[EXEC] ${status.tools.vivado.path} -mode batch -nojournal -nolog -source design_1.tcl`);
    const exitCode = await runSpawnedCommand(
      status.tools.vivado.path,
      ['-mode', 'batch', '-nojournal', '-nolog', '-source', 'design_1.tcl'],
      artifactDir,
      append
    );

    const durationMs = Date.now() - startedAt;
    if (exitCode !== 0) {
      append(`[ERROR] Vivado exited with code ${exitCode}.`);
      db.update(buildRuns)
        .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
        .where(eq(buildRuns.id, buildId))
        .run();
      buildBus.emitComplete(buildId, 'failed', null, durationMs);
      return;
    }

    const artifactPath = `build/${projSafe}.bit, build/${projSafe}.xsa`;
    db.update(buildRuns)
      .set({ status: 'success', artifactPath, durationMs, logsText: logLines.join('\n') })
      .where(eq(buildRuns.id, buildId))
      .run();

    db.update(projects)
      .set({ status: 'bitstream_ready', updatedAt: new Date().toISOString() })
      .where(eq(projects.id, projectId))
      .run();

    buildBus.emitComplete(buildId, 'success', artifactPath, durationMs);
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    append(`[ERROR] Real Vivado build crashed: ${(err as Error).message}`);
    db.update(buildRuns)
      .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitComplete(buildId, 'failed', null, durationMs);
  }
}

export async function runRealVitisBuild(buildId: number, projectId: number) {
  const startedAt = Date.now();
  const loaded = loadProjectBundleInput(projectId);
  if (!loaded) return;

  const { project, nodes, edges, pins } = loaded;
  const projSafe = project.name.replace(/[^a-zA-Z0-9_]/g, '_');
  const { append, logLines } = createBuildLogger(buildId);

  try {
    const { artifactDir } = writeWorkspaceArtifacts(projectId, project, nodes, edges, pins);
    append(`[REAL CLI] Synced src/${projSafe}.c, vitis_build.tcl, Makefile -> ${artifactDir}`);

    const status = getLocalToolchainStatus();
    if (!status.tools.xsct.available || !status.tools.xsct.path) {
      append(`[ERROR] Xilinx XSCT / Vitis CLI ('xsct') was not found on this machine.`);
      append(`[HINT] Source <Xilinx>/Vitis/2023.2/settings64.sh or set XSCT_BIN before starting ZYNQ Programmable Studio.`);
      const durationMs = Date.now() - startedAt;
      db.update(buildRuns)
        .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
        .where(eq(buildRuns.id, buildId))
        .run();
      buildBus.emitComplete(buildId, 'failed', null, durationMs);
      return;
    }

    const xsaFile = path.join(artifactDir, 'build', `${projSafe}.xsa`);
    if (!fs.existsSync(xsaFile)) {
      append(`[ERROR] Hardware handoff archive missing: ${xsaFile}`);
      append(`[HINT] Run "Vivado Bitstream" first in Real CLI mode so design_1.tcl exports build/${projSafe}.xsa.`);
      const durationMs = Date.now() - startedAt;
      db.update(buildRuns)
        .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
        .where(eq(buildRuns.id, buildId))
        .run();
      buildBus.emitComplete(buildId, 'failed', null, durationMs);
      return;
    }

    append(`[EXEC] ${status.tools.xsct.path} vitis_build.tcl`);
    const exitCode = await runSpawnedCommand(
      status.tools.xsct.path,
      ['vitis_build.tcl'],
      artifactDir,
      append
    );

    if (exitCode !== 0) {
      const durationMs = Date.now() - startedAt;
      append(`[ERROR] XSCT exited with code ${exitCode}.`);
      db.update(buildRuns)
        .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
        .where(eq(buildRuns.id, buildId))
        .run();
      buildBus.emitComplete(buildId, 'failed', null, durationMs);
      return;
    }

    let artifactPath = `build/ebaz_freertos.elf`;
    const bifPath = path.join(artifactDir, 'build', 'boot.bif');
    const fsblPath = path.join(artifactDir, 'build', 'fsbl.elf');
    if (status.tools.bootgen.available && status.tools.bootgen.path && fs.existsSync(bifPath) && fs.existsSync(fsblPath)) {
      append(`[EXEC] ${status.tools.bootgen.path} -arch zynq -image ./build/boot.bif -o ./build/BOOT.BIN -w`);
      const bgCode = await runSpawnedCommand(
        status.tools.bootgen.path,
        ['-arch', 'zynq', '-image', './build/boot.bif', '-o', './build/BOOT.BIN', '-w'],
        artifactDir,
        append
      );
      if (bgCode === 0) {
        artifactPath = `build/ebaz_freertos.elf, build/BOOT.BIN`;
      }
    }

    const durationMs = Date.now() - startedAt;
    db.update(buildRuns)
      .set({ status: 'success', artifactPath, durationMs, logsText: logLines.join('\n') })
      .where(eq(buildRuns.id, buildId))
      .run();

    buildBus.emitComplete(buildId, 'success', artifactPath, durationMs);
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    append(`[ERROR] Real Vitis/XSCT build crashed: ${(err as Error).message}`);
    db.update(buildRuns)
      .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitComplete(buildId, 'failed', null, durationMs);
  }
}

export async function runRealFlashTarget(
  buildId: number,
  projectId: number,
  transport: 'ssh' | 'uart' | 'both' | 'jtag' = 'both'
) {
  const startedAt = Date.now();
  const loaded = loadProjectBundleInput(projectId);
  if (!loaded) return;

  const { project, nodes, edges, pins } = loaded;
  const projSafe = project.name.replace(/[^a-zA-Z0-9_]/g, '_');
  const { append, logLines } = createBuildLogger(buildId);

  try {
    const { artifactDir } = writeWorkspaceArtifacts(projectId, project, nodes, edges, pins);
    const status = getLocalToolchainStatus();

    const bitFile = path.join(artifactDir, 'build', `${projSafe}.bit`);
    const elfFile = path.join(artifactDir, 'build', 'ebaz_freertos.elf');
    if (!fs.existsSync(bitFile) || !fs.existsSync(elfFile)) {
      append(`[ERROR] Missing build artifacts (${projSafe}.bit and/or ebaz_freertos.elf). Run Vivado & Vitis builds first.`);
      const durationMs = Date.now() - startedAt;
      db.update(buildRuns)
        .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
        .where(eq(buildRuns.id, buildId))
        .run();
      buildBus.emitComplete(buildId, 'failed', null, durationMs);
      return;
    }

    // Prefer JTAG deployment via XSCT for bare-metal/FreeRTOS on EBAZ4205
    if (transport === 'jtag' || (transport === 'both' && status.tools.xsct.available)) {
      if (!status.tools.xsct.available || !status.tools.xsct.path) {
        append(`[ERROR] JTAG flashing requires Xilinx 'xsct' + hw_server connected to EBAZ4205.`);
        const durationMs = Date.now() - startedAt;
        db.update(buildRuns)
          .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
          .where(eq(buildRuns.id, buildId))
          .run();
        buildBus.emitComplete(buildId, 'failed', null, durationMs);
        return;
      }

      append(`[EXEC] ${status.tools.xsct.path} flash_jtag.tcl (Programming PL + FreeRTOS ELF via JTAG)`);
      const code = await runSpawnedCommand(
        status.tools.xsct.path,
        ['flash_jtag.tcl'],
        artifactDir,
        append
      );
      const durationMs = Date.now() - startedAt;
      if (code !== 0) {
        append(`[ERROR] JTAG deploy failed (exit ${code}). Check JTAG cable / hw_server.`);
        db.update(buildRuns)
          .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
          .where(eq(buildRuns.id, buildId))
          .run();
        buildBus.emitComplete(buildId, 'failed', null, durationMs);
        return;
      }
    } else if (transport === 'ssh' || transport === 'both') {
      if (!SAFE_SSH_HOST_RE.test(project.sshHost)) {
        throw new Error(`Invalid SSH host format: ${project.sshHost}`);
      }
      const scpPath = findInPath(['scp']);
      if (!scpPath || !status.tools.ssh.path) {
        append(`[ERROR] 'ssh'/'scp' binaries not found on host, and no XSCT JTAG available.`);
        const durationMs = Date.now() - startedAt;
        db.update(buildRuns)
          .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
          .where(eq(buildRuns.id, buildId))
          .run();
        buildBus.emitComplete(buildId, 'failed', null, durationMs);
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
        const durationMs = Date.now() - startedAt;
        append(`[ERROR] SCP transfer failed (exit ${scpCode}).`);
        db.update(buildRuns)
          .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
          .where(eq(buildRuns.id, buildId))
          .run();
        buildBus.emitComplete(buildId, 'failed', null, durationMs);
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
        const durationMs = Date.now() - startedAt;
        append(`[ERROR] SSH fpga_manager command failed (exit ${sshCode}).`);
        db.update(buildRuns)
          .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
          .where(eq(buildRuns.id, buildId))
          .run();
        buildBus.emitComplete(buildId, 'failed', null, durationMs);
        return;
      }
    } else if (transport === 'uart') {
      if (!SAFE_UART_PORT_RE.test(project.uartPort)) {
        throw new Error(`Invalid UART port format: ${project.uartPort}`);
      }
      append(`[INFO] FreeRTOS bare-metal flashing over UART alone is not supported by Zynq BootROM unless JTAG or SD BOOT.BIN is used.`);
      append(`[INFO] UART monitor ready on ${project.uartPort} (115200 8N1). Use JTAG or copy build/BOOT.BIN to MicroSD.`);
    }

    const durationMs = Date.now() - startedAt;
    const artifactPath = `build/${projSafe}.bit, build/ebaz_freertos.elf`;
    db.update(buildRuns)
      .set({ status: 'success', artifactPath, durationMs, logsText: logLines.join('\n') })
      .where(eq(buildRuns.id, buildId))
      .run();

    db.update(projects)
      .set({ status: 'deployed', updatedAt: new Date().toISOString() })
      .where(eq(projects.id, projectId))
      .run();

    buildBus.emitComplete(buildId, 'success', artifactPath, durationMs);
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    append(`[ERROR] Real target deploy failed: ${(err as Error).message}`);
    db.update(buildRuns)
      .set({ status: 'failed', durationMs, logsText: logLines.join('\n') })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitComplete(buildId, 'failed', null, durationMs);
  }
}
