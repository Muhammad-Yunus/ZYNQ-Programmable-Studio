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
  fs.writeFileSync(path.join(artifactDir, 'vitis_build.tcl'), generateVitisTcl(project, nodes), 'utf8');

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
    [140, `[OK] Build succeeded. Ready to deploy via Xilinx JTAG Debug Probe (${project.jtagServer || 'tcp:127.0.0.1:3121'}).`],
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
  transport: 'jtag_pl' | 'jtag_all' | 'jtag' | 'ssh' | 'uart' | 'both' = 'jtag_all'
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
  const jtagServer = project.jtagServer || 'tcp:127.0.0.1:3121';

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
  const isPlOnly = transport === 'jtag_pl';

  const steps: Array<[number, string]> = isPlOnly
    ? [
        [150, `[MOCK JTAG] Xilinx Vivado Hardware Manager (Target: EBAZ4205 XC7Z010-CLG400)`],
        [200, `[1/3] connect_hw_server -url ${jtagServer} -> Digilent/Xilinx JTAG Debug Probe (15 MHz TCK)`],
        [220, `[2/3] open_hw_target -> Detected device: xc7z010_1 (IDCODE: 0x13722093), arm_dap_0`],
        [260, `[3/3] program_hw_devices xc7z010_1 -> Programming ./build/${projSafe}.bit... Done.`],
        [140, `[OK] PL Bitstream programmed via JTAG Debug Probe (Simulated Mock Runner).`],
      ]
    : [
        [150, `[MOCK JTAG] Vitis XSCT Debug Probe Deploy (Target: EBAZ4205 • OS: ${project.osType} v10.4.3)`],
        [200, `[1/4] connect -url ${jtagServer} -> hw_server connected (Digilent/Xilinx JTAG Debug Probe)`],
        [220, `[2/4] targets -set {APU*} ; rst -system ; fpga -file ./build/${projSafe}.bit -> Done.`],
        [240, `[3/4] targets -set {ARM*#0} ; source ps7_init.tcl ; ps7_init ; ps7_post_config -> DDR3/MIO ready.`],
        [260, `[4/4] dow ./build/ebaz_freertos.elf (158 KB) ; con -> Simulated completion (no physical board connected).`],
        [160, `[INFO] [MOCK JTAG] ${clkInst} PL_XTAL ${clkMhz}MHz configured in project. Connect real hardware via 'Serial Client' (${project.uartPort} @ 115200) for live UART/Waveform data.`],
      ];

  try {
    for (const [ms, line] of steps) {
      await delay(ms);
      append(line);
    }

    const durationMs = Date.now() - startedAt;
    const artifactPath = isPlOnly
      ? `build/${projSafe}.bit`
      : `build/${projSafe}.bit, build/ebaz_freertos.elf`;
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
      .set({ status: isPlOnly ? 'bitstream_ready' : 'deployed', updatedAt: new Date().toISOString() })
      .where(eq(projects.id, projectId))
      .run();

    buildBus.emitComplete(buildId, 'success', artifactPath, durationMs);
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    append(`[ERROR] JTAG Flash failed: ${(err as Error).message}`);
    db.update(buildRuns)
      .set({ status: 'failed', durationMs })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitComplete(buildId, 'failed', null, durationMs);
  }
}
