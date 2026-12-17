import fs from 'fs';
import path from 'path';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { buildRuns, pinMappings, projectGraphs, projects } from '../db/schema';
import { getNodeDomain } from '../../src/shared/blockTemplates';
import type { PinMapping, ProjectRecord, SchematicEdge, SchematicNode } from '../../src/shared/types';
import { buildBus } from './buildBus';
import { generateFreeRtosC, generateVitisTcl } from './codeGenerator';

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runMockVitisBuild(buildId: number, projectId: number) {
  const startedAt = Date.now();
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get() as
    | ProjectRecord
    | undefined;
  if (!project) return;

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
  const projSafe = project.name.replace(/[^a-zA-Z0-9_]/g, '_');

  const artifactDir = path.resolve(process.cwd(), 'data', 'artifacts', String(projectId));
  fs.mkdirSync(artifactDir, { recursive: true });
  fs.writeFileSync(path.join(artifactDir, `${projSafe}.c`), generateFreeRtosC(project, nodes, pins), 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'vitis_build.tcl'), generateVitisTcl(project), 'utf8');

  const logLines: string[] = [];
  const append = (line: string) => {
    logLines.push(line);
    db.update(buildRuns)
      .set({ logsText: logLines.join('\n'), status: 'running' })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitLine(buildId, line);
  };

  const plCount = nodes.filter((n) => getNodeDomain(n) === 'pl').length;
  const psNodes = nodes.filter((n) => getNodeDomain(n) === 'ps');
  const textKb = 136 + psNodes.length * 6 + plCount * 2;
  const dataKb = 14 + pins.length;
  const bssKb = 64;

  const steps: Array<[number, string]> = [
    [160, `[HOST PC] Target: EBAZ4205 (XC7Z010) • Operating System: ${project.osType} v10.4.3`],
    [200, `[SCOPE] Compiling ${psNodes.length} PS FreeRTOS modules (${psNodes.map((n) => n.instanceName).join(', ') || 'Core'}) + ${plCount} PL MMIO drivers...`],
    [220, `[1/4] xsct vitis_build.tcl -> Configuring FreeRTOS BSP (ps7_cortexa9_0, lwIP, XilFFS)...`],
    [260, `[2/4] arm-none-eabi-gcc -mcpu=cortex-a9 -mfpu=neon -mfloat-abi=hard -O3 -c ${projSafe}.c -o build/${projSafe}.o`],
    [280, `[3/4] arm-none-eabi-gcc -mcpu=cortex-a9 -Wl,-T,lscript.ld build/${projSafe}.o -o build/ebaz_freertos.elf`],
    [220, `[4/4] Linking firmware: build/ebaz_freertos.elf (Text: ${textKb} KB, Data: ${dataKb} KB, BSS: ${bssKb} KB)`],
    [140, `[OK] Build succeeded. Ready to flash via SSH (${project.sshHost}) or UART (${project.uartPort}).`],
  ];

  try {
    for (const [ms, line] of steps) {
      await delay(ms);
      append(line);
    }

    fs.writeFileSync(
      path.join(artifactDir, 'ebaz_freertos.elf'),
      `ELF_ARM_CORTEX_A9_FREERTOS:${projSafe}:text=${textKb}KB\n`,
      'utf8'
    );

    const durationMs = Date.now() - startedAt;
    const artifactPath = `build/ebaz_freertos.elf`;
    db.update(buildRuns)
      .set({
        status: 'success',
        artifactPath,
        durationMs,
        logsText: logLines.join('\n'),
      })
      .where(eq(buildRuns.id, buildId))
      .run();

    buildBus.emitComplete(buildId, 'success', artifactPath, durationMs);
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    append(`[ERROR] Vitis SDK build failed: ${(err as Error).message}`);
    db.update(buildRuns)
      .set({ status: 'failed', durationMs })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitComplete(buildId, 'failed', null, durationMs);
  }
}

export async function runMockFlashTarget(
  buildId: number,
  projectId: number,
  transport: 'ssh' | 'uart' | 'both' = 'both'
) {
  const startedAt = Date.now();
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get() as
    | ProjectRecord
    | undefined;
  if (!project) return;

  const graphRow = db
    .select()
    .from(projectGraphs)
    .where(eq(projectGraphs.projectId, projectId))
    .get();
  const nodes: SchematicNode[] = graphRow ? JSON.parse(graphRow.nodesJson) : [];
  const projSafe = project.name.replace(/[^a-zA-Z0-9_]/g, '_');

  const logLines: string[] = [];
  const append = (line: string) => {
    logLines.push(line);
    db.update(buildRuns)
      .set({ logsText: logLines.join('\n'), status: 'running' })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitLine(buildId, line);
  };

  const clkNode = nodes.find((n) => n.type === 'clock_gen');
  const clkInst = clkNode?.instanceName || 'Clock_1';
  const clkMhz = clkNode?.config?.clockFreqMhz || project.clockFreqMhz || 50;

  const linkLine =
    transport === 'uart'
      ? `[3/4] Connecting to EBAZ4205 via UART (${project.uartPort}, 115200 8N1)... Connected.`
      : transport === 'ssh'
      ? `[3/4] Connecting to EBAZ4205 via SSH (root@${project.sshHost})... Connected.`
      : `[3/4] Connecting to EBAZ4205 via SSH (${project.sshHost}) and UART (${project.uartPort})... Connected.`;

  const steps: Array<[number, string]> = [
    [160, `[HOST PC] Target: EBAZ4205 (XC7Z010) • Operating System: ${project.osType} v10.4.3`],
    [220, `[1/4] arm-none-eabi-gcc -mcpu=cortex-a9 -mfpu=neon -mfloat-abi=hard -O3 -c ${projSafe}.c -o build/${projSafe}.o`],
    [240, `[2/4] Linking firmware: build/ebaz_freertos.elf (Text: 142 KB, Data: 16 KB, BSS: 64 KB)`],
    [260, linkLine],
    [180, `[4/4] Flashing Target EBAZ4205:`],
    [260, `  -> Writing bitstream ${projSafe}.bit to FPGA Manager (/sys/class/fpga_manager/fpga0/firmware)... Done.`],
    [240, `  -> Loading ebaz_freertos.elf into RAM / flash memory... Done (158 KB transferred).`],
    [260, `  -> Starting FreeRTOS Scheduler on ARM Cortex-A9 Core 0... Running.`],
    [200, `[INFO] [EBAZ4205 FreeRTOS] ${clkInst} PL_XTAL ${clkMhz}MHz Active | DMA Initiated | Task: FFT_Task running.`],
  ];

  try {
    for (const [ms, line] of steps) {
      await delay(ms);
      append(line);
    }

    const durationMs = Date.now() - startedAt;
    const artifactPath = `build/${projSafe}.bit, build/ebaz_freertos.elf`;
    db.update(buildRuns)
      .set({
        status: 'success',
        artifactPath,
        durationMs,
        logsText: logLines.join('\n'),
      })
      .where(eq(buildRuns.id, buildId))
      .run();

    db.update(projects)
      .set({ status: 'deployed', updatedAt: new Date().toISOString() })
      .where(eq(projects.id, projectId))
      .run();

    buildBus.emitComplete(buildId, 'success', artifactPath, durationMs);
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    append(`[ERROR] Deploy/Flash failed: ${(err as Error).message}`);
    db.update(buildRuns)
      .set({ status: 'failed', durationMs })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitComplete(buildId, 'failed', null, durationMs);
  }
}
