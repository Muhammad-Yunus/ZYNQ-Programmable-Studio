import fs from 'fs';
import path from 'path';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { buildRuns, pinMappings, projectGraphs, projects } from '../db/schema';
import { getNodeDomain } from '../../src/shared/blockTemplates';
import type { PinMapping, ProjectRecord, SchematicEdge, SchematicNode } from '../../src/shared/types';
import { getArtifactsBaseDir } from '../logger';
import { buildBus } from './buildBus';
import { generateAllCode } from './codeGenerator';
import {
  computeVivadoInputHashes,
  VIVADO_CACHE_VERSION,
  type VivadoCacheManifest,
} from './realToolchainRunner';

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runMockVivadoBuild(
  buildId: number,
  projectId: number,
  options: { forceRebuild?: boolean } = {}
) {
  const forceRebuild = Boolean(options.forceRebuild);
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

  const plNodes = nodes.filter((n) => getNodeDomain(n) === 'pl');
  const psNodes = nodes.filter((n) => getNodeDomain(n) === 'ps');

  const projSafe = project.name.replace(/[^a-zA-Z0-9_]/g, '_');
  const artifactDir = path.join(getArtifactsBaseDir(), String(projectId));
  const buildDir = path.join(artifactDir, 'build');
  const rtlDir = path.join(artifactDir, 'rtl');
  fs.mkdirSync(buildDir, { recursive: true });
  fs.mkdirSync(rtlDir, { recursive: true });

  const bundle = generateAllCode(project, nodes, edges, pins);
  for (const vf of bundle.verilogFiles) {
    fs.writeFileSync(path.join(rtlDir, vf.filename), vf.content, 'utf8');
  }
  fs.writeFileSync(path.join(artifactDir, 'design_1.tcl'), bundle.vivadoTcl, 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'ebaz4205.xdc'), bundle.xdc, 'utf8');

  const logLines: string[] = [];
  const append = (line: string) => {
    logLines.push(line);
    db.update(buildRuns)
      .set({ logsText: logLines.join('\n'), status: 'running' })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitLine(buildId, line);
  };

  const cachePath = path.join(buildDir, '.vivado_cache.json');
  const bitOut = path.join(buildDir, `${projSafe}.bit`);
  const xsaOut = path.join(buildDir, `${projSafe}.xsa`);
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

  try {
    if (
      !forceRebuild &&
      prevCache?.succeeded &&
      prevCache.cacheVersion === VIVADO_CACHE_VERSION &&
      prevCache.hwHash === hashes.hwHash &&
      fs.existsSync(bitOut) &&
      fs.existsSync(xsaOut)
    ) {
      append(`[CACHE] Hardware inputs unchanged (design_1.tcl, ebaz4205.xdc, rtl/*.v match last successful build).`);
      append(`[CACHE] Reusing ${projSafe}.bit & ${projSafe}.xsa (mock mode).`);
      append(`[HINT] Use "Rebuild Bitstream (Full)" under the Deploy dropdown if you want to bypass cache.`);
      const durationMs = Date.now() - startedAt;
      const artifactPath = `build/${projSafe}.bit, build/${projSafe}.xsa (cached)`;
      db.update(buildRuns)
        .set({ status: 'success', artifactPath, durationMs, logsText: logLines.join('\n') })
        .where(eq(buildRuns.id, buildId))
        .run();
      if (project.status === 'draft') {
        db.update(projects)
          .set({ status: 'bitstream_ready', updatedAt: new Date().toISOString() })
          .where(eq(projects.id, projectId))
          .run();
      }
      buildBus.emitComplete(buildId, 'success', artifactPath, durationMs);
      return;
    }

    const modeTag = forceRebuild
      ? `[CACHE] Full build mode (forceRebuild requested): running design_1.tcl from scratch.`
      : prevCache?.succeeded &&
        prevCache.cacheVersion === VIVADO_CACHE_VERSION &&
        prevCache.bdHash === hashes.bdHash
      ? `[CACHE] Incremental mode: ${
          prevCache.rtlHash !== hashes.rtlHash
            ? 'RTL changed -> Synth + P&R + Bitstream'
            : 'XDC constraints changed -> skipping Synth, re-running P&R + Bitstream'
        }.`
      : `[CACHE] Full build mode: running design_1.tcl from scratch.`;

    // Resource utilization computed strictly from PL bitstream-dependent blocks (0 LUTs for PS software blocks)
    const lutEstimate = Math.min(17600, 1180 + plNodes.length * 520);
    const ffEstimate = Math.min(35200, 1540 + plNodes.length * 640);
    const bramEstimate = Math.min(
      60,
      2 +
        plNodes.filter((n) =>
          ['fifo_buffer', 'dma_controller', 'axi_vdma', 'ila_probe', 'fft_pl_ip', 'sobel_video'].includes(
            n.type
          )
        ).length *
          4
    );
    const dspEstimate = Math.min(
      80,
      plNodes.filter((n) =>
        [
          'fir_filter',
          'fft_pl_ip',
          'complex_mult',
          'cic_decimator',
          'sdr_ddc',
          'sdr_duc',
          'costas_pll',
          'iir_biquad',
        ].includes(n.type)
      ).length * 8
    );

    const plCellList = plNodes.map((n) => n.instanceName).join(', ') || 'processing_system7_0';
    const psCellList = psNodes.map((n) => n.instanceName).join(', ') || 'None';

    const steps: Array<[number, string]> = [
      [120, modeTag],
      [
        180,
        `[HOST PC] Mode: ${project.toolchainMode === 'real' ? 'Vivado CLI Bridge (Simulated Sandbox)' : 'Mock Vivado Runner'} | Target: xc7z010clg400-1 (EBAZ4205)`,
      ],
      [240, `[CMD] vivado -mode batch -source data/artifacts/${projectId}/design_1.tcl`],
      [
        260,
        `INFO: [Vivado 2023.2] Block Design design_1: ${plNodes.length} PL Bitstream IP cells, ${psNodes.length} PS-only software modules (excluded from PL synth), ${edges.length} nets`,
      ],
      [
        220,
        `INFO: [PS-Domain] Bypassing PL synthesis for PS FreeRTOS modules (0 PL LUTs): ${psCellList}`,
      ],
      [
        250,
        `INFO: [BD 41-1029] Applying EBAZ4205 XDC constraints (${pins.length} pins mapped) -> ebaz4205.xdc`,
      ],
      [300, `INFO: [Synth 8-6157] Running synth_1 on design_1_wrapper...`],
      [340, `INFO: [Synth 8-3331] Synthesizing PL cells: processing_system7_0, ${plCellList}... Done.`],
      [340, `INFO: [Impl 1-101] Running opt_design -> place_design -> route_design (impl_1)...`],
      [
        300,
        `INFO: [Timing 38-91] Timing Summary: WNS = +1.428 ns | TNS = 0.000 ns | WHS = +0.114 ns (All constraints MET)`,
      ],
      [
        220,
        `INFO: [Utilization] PL LUT: ${lutEstimate}/17600 (${((lutEstimate / 17600) * 100).toFixed(1)}%) | FF: ${ffEstimate}/35200 | BRAM: ${bramEstimate}/60 | DSP48: ${dspEstimate}/80`,
      ],
      [280, `INFO: [Vivado 12-1818] write_bitstream -force build/${projSafe}.bit -> Completed.`],
      [
        200,
        `INFO: [Vivado 12-2400] write_hw_platform -fixed -include_bit -file build/${projSafe}.xsa -> Exported.`,
      ],
    ];

    for (const [ms, msg] of steps) {
      await delay(ms);
      append(msg);
    }

    const bitPayload = `XILINX_BITSTREAM_MOCK_XC7Z010_CLG400:${projSafe}:pl=${plNodes.length}:ps=${psNodes.length}:${new Date().toISOString()}\n`;
    const xsaPayload = `ZYNQFLOW_XSA_ARCHIVE:${projSafe}:pl=${plNodes.length}:ps=${psNodes.length}:edges=${edges.length}\n`;
    fs.writeFileSync(bitOut, bitPayload, 'utf8');
    fs.writeFileSync(xsaOut, xsaPayload, 'utf8');
    fs.writeFileSync(path.join(artifactDir, `${projSafe}.bit`), bitPayload, 'utf8');
    fs.writeFileSync(path.join(artifactDir, `${projSafe}.xsa`), xsaPayload, 'utf8');
    fs.writeFileSync(
      cachePath,
      JSON.stringify(
        {
          cacheVersion: VIVADO_CACHE_VERSION,
          hwHash: hashes.hwHash,
          bdHash: hashes.bdHash,
          rtlHash: hashes.rtlHash,
          xdcHash: hashes.xdcHash,
          succeeded: true,
          updatedAt: new Date().toISOString(),
        } satisfies VivadoCacheManifest,
        null,
        2
      ),
      'utf8'
    );

    const durationMs = Date.now() - startedAt;
    const artifactPath = `build/${projSafe}.bit, build/${projSafe}.xsa`;

    db.update(buildRuns)
      .set({
        status: 'success',
        artifactPath,
        durationMs,
        logsText: logLines.join('\n'),
      })
      .where(eq(buildRuns.id, buildId))
      .run();

    if (project.status === 'draft') {
      db.update(projects)
        .set({ status: 'bitstream_ready', updatedAt: new Date().toISOString() })
        .where(eq(projects.id, projectId))
        .run();
    }

    buildBus.emitComplete(buildId, 'success', artifactPath, durationMs);
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const errMsg = `[ERROR] Vivado runner aborted: ${(err as Error).message}`;
    append(errMsg);
    db.update(buildRuns)
      .set({ status: 'failed', durationMs })
      .where(eq(buildRuns.id, buildId))
      .run();
    buildBus.emitComplete(buildId, 'failed', null, durationMs);
  }
}
