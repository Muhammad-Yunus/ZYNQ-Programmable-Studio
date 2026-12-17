import { desc, eq } from 'drizzle-orm';
import express from 'express';
import { db } from './db';
import { buildRuns, pinMappings, projectGraphs, projects } from './db/schema';
import { buildTemplateGraph } from './db/seed';
import { buildBus, type BuildLogEvent } from './toolchain/buildBus';
import { generateAllCode } from './toolchain/codeGenerator';
import { runMockVitisBuild, runMockFlashTarget } from './toolchain/mockVitisRunner';
import { runMockVivadoBuild } from './toolchain/mockVivadoRunner';
import {
  getLocalToolchainStatus,
  runRealFlashTarget,
  runRealVitisBuild,
  runRealVivadoBuild,
} from './toolchain/realToolchainRunner';
import { getBlockLibraryItem, getNodeDomain } from '../src/shared/blockTemplates';
import type {
  PinMapping,
  ProjectRecord,
  SchematicEdge,
  SchematicNode,
} from '../src/shared/types';

export const apiRouter = express.Router();

apiRouter.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'ZYNQ Programmable Studio Toolchain Backend' });
});

apiRouter.get('/toolchain/status', (_req, res) => {
  res.json(getLocalToolchainStatus());
});

apiRouter.get('/projects', (_req, res) => {
  const allProjects = db.select().from(projects).orderBy(desc(projects.updatedAt)).all();
  const graphs = db.select().from(projectGraphs).all();
  const builds = db.select().from(buildRuns).orderBy(desc(buildRuns.createdAt)).all();

  const graphByProject = new Map(graphs.map((g) => [g.projectId, g]));
  const lastBuildByProject = new Map<number, string>();
  for (const b of builds) {
    if (!lastBuildByProject.has(b.projectId)) {
      lastBuildByProject.set(b.projectId, b.createdAt);
    }
  }

  const enriched = allProjects.map((p) => {
    const g = graphByProject.get(p.id);
    const nodes: SchematicNode[] = g ? JSON.parse(g.nodesJson) : [];
    const edges: SchematicEdge[] = g ? JSON.parse(g.edgesJson) : [];
    const plCount = nodes.filter((n) => getNodeDomain(n) === 'pl').length;
    const psCount = nodes.filter((n) => getNodeDomain(n) === 'ps').length;
    return {
      ...p,
      blockCount: nodes.length,
      netCount: edges.length,
      plCount,
      psCount,
      lastBuildAt: lastBuildByProject.get(p.id) ?? null,
    };
  });

  res.json(enriched);
});

apiRouter.post('/projects', (req, res) => {
  const {
    name,
    description = '',
    template = 'adc_fft',
    sshHost = '192.168.1.100',
    uartPort = '/dev/ttyUSB0',
    clockFreqMhz = 50,
  } = req.body ?? {};

  if (!name || typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'Project name is required' });
    return;
  }

  const now = new Date().toISOString();
  const created = db
    .insert(projects)
    .values({
      name: name.trim(),
      description: String(description),
      targetBoard: 'EBAZ4205_XC7Z010',
      osType: 'FreeRTOS',
      clockFreqMhz: Number(clockFreqMhz) || 50,
      sshHost: String(sshHost),
      uartPort: String(uartPort),
      toolchainMode: 'mock',
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();

  const tpl = buildTemplateGraph(String(template || 'adc_fft'));

  db.insert(projectGraphs)
    .values({
      projectId: created.id,
      nodesJson: JSON.stringify(tpl.nodes),
      edgesJson: JSON.stringify(tpl.edges),
    })
    .run();

  for (const pin of tpl.pins) {
    db.insert(pinMappings)
      .values({
        projectId: created.id,
        ...pin,
      })
      .run();
  }

  const plCount = tpl.nodes.filter((n) => getNodeDomain(n) === 'pl').length;
  const psCount = tpl.nodes.filter((n) => getNodeDomain(n) === 'ps').length;

  res.status(201).json({
    ...created,
    blockCount: tpl.nodes.length,
    netCount: tpl.edges.length,
    plCount,
    psCount,
    lastBuildAt: null,
  });
});

apiRouter.post('/projects/:id/duplicate', (req, res) => {
  const id = Number(req.params.id);
  const src = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!src) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const now = new Date().toISOString();
  const copy = db
    .insert(projects)
    .values({
      name: `${src.name}_copy`,
      description: src.description,
      targetBoard: src.targetBoard,
      osType: src.osType,
      clockFreqMhz: src.clockFreqMhz,
      sshHost: src.sshHost,
      uartPort: src.uartPort,
      toolchainMode: src.toolchainMode,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();

  const srcGraph = db.select().from(projectGraphs).where(eq(projectGraphs.projectId, id)).get();
  db.insert(projectGraphs)
    .values({
      projectId: copy.id,
      nodesJson: srcGraph?.nodesJson ?? '[]',
      edgesJson: srcGraph?.edgesJson ?? '[]',
    })
    .run();

  const srcPins = db.select().from(pinMappings).where(eq(pinMappings.projectId, id)).all();
  for (const pin of srcPins) {
    db.insert(pinMappings)
      .values({
        projectId: copy.id,
        nodeId: pin.nodeId,
        signalName: pin.signalName,
        ebazPin: pin.ebazPin,
        headerGroup: pin.headerGroup,
        ioStandard: pin.ioStandard,
        direction: pin.direction,
      })
      .run();
  }

  res.status(201).json(copy);
});

apiRouter.get('/projects/:id', (req, res) => {
  const id = Number(req.params.id);
  const project = db.select().from(projects).where(eq(projects.id, id)).get() as
    | ProjectRecord
    | undefined;
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const graphRow = db.select().from(projectGraphs).where(eq(projectGraphs.projectId, id)).get();
  const rawNodes: SchematicNode[] = graphRow ? JSON.parse(graphRow.nodesJson) : [];
  const nodes: SchematicNode[] = rawNodes.map((n) => ({
    ...n,
    domain: getNodeDomain(n),
    vlnv: n.vlnv || getBlockLibraryItem(n.type)?.vlnv,
  }));
  const edges: SchematicEdge[] = graphRow ? JSON.parse(graphRow.edgesJson) : [];
  const pins = db
    .select()
    .from(pinMappings)
    .where(eq(pinMappings.projectId, id))
    .all() as PinMapping[];
  const builds = db
    .select()
    .from(buildRuns)
    .where(eq(buildRuns.projectId, id))
    .orderBy(desc(buildRuns.createdAt))
    .all();

  const codegen = generateAllCode(project, nodes, edges, pins);

  res.json({
    project,
    nodes,
    edges,
    pins,
    builds,
    codegen,
  });
});

apiRouter.patch('/projects/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!existing) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const { name, description, sshHost, uartPort, clockFreqMhz, toolchainMode, status } = req.body ?? {};
  const updated = db
    .update(projects)
    .set({
      name: typeof name === 'string' && name.trim() ? name.trim() : existing.name,
      description: typeof description === 'string' ? description : existing.description,
      sshHost: typeof sshHost === 'string' ? sshHost : existing.sshHost,
      uartPort: typeof uartPort === 'string' ? uartPort : existing.uartPort,
      clockFreqMhz: clockFreqMhz !== undefined ? Number(clockFreqMhz) : existing.clockFreqMhz,
      toolchainMode:
        toolchainMode === 'real' || toolchainMode === 'mock'
          ? toolchainMode
          : existing.toolchainMode,
      status:
        status === 'draft' || status === 'bitstream_ready' || status === 'deployed'
          ? status
          : existing.status,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(projects.id, id))
    .returning()
    .get() as ProjectRecord;

  const graphRow = db.select().from(projectGraphs).where(eq(projectGraphs.projectId, id)).get();
  const nodes: SchematicNode[] = graphRow ? JSON.parse(graphRow.nodesJson) : [];
  const edges: SchematicEdge[] = graphRow ? JSON.parse(graphRow.edgesJson) : [];
  const pins = db.select().from(pinMappings).where(eq(pinMappings.projectId, id)).all() as PinMapping[];

  res.json({
    project: updated,
    codegen: generateAllCode(updated, nodes, edges, pins),
  });
});

apiRouter.delete('/projects/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!existing) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  db.delete(projects).where(eq(projects.id, id)).run();
  res.json({ deleted: true, id });
});

apiRouter.put('/projects/:id/graph', (req, res) => {
  const id = Number(req.params.id);
  const project = db.select().from(projects).where(eq(projects.id, id)).get() as
    | ProjectRecord
    | undefined;
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const { nodes = [], edges = [] } = req.body ?? {};
  const existingGraph = db
    .select()
    .from(projectGraphs)
    .where(eq(projectGraphs.projectId, id))
    .get();

  const nodesJson = JSON.stringify(nodes);
  const edgesJson = JSON.stringify(edges);

  if (existingGraph) {
    db.update(projectGraphs)
      .set({ nodesJson, edgesJson })
      .where(eq(projectGraphs.projectId, id))
      .run();
  } else {
    db.insert(projectGraphs).values({ projectId: id, nodesJson, edgesJson }).run();
  }

  db.update(projects)
    .set({ updatedAt: new Date().toISOString() })
    .where(eq(projects.id, id))
    .run();

  const pins = db.select().from(pinMappings).where(eq(pinMappings.projectId, id)).all() as PinMapping[];
  const codegen = generateAllCode(project, nodes, edges, pins);

  res.json({ ok: true, codegen });
});

apiRouter.put('/projects/:id/pins', (req, res) => {
  const id = Number(req.params.id);
  const project = db.select().from(projects).where(eq(projects.id, id)).get() as
    | ProjectRecord
    | undefined;
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const { pins = [] } = req.body ?? {};
  db.delete(pinMappings).where(eq(pinMappings.projectId, id)).run();

  for (const p of pins) {
    if (!p.ebazPin || !p.signalName) continue;
    db.insert(pinMappings)
      .values({
        projectId: id,
        nodeId: String(p.nodeId || 'board_io'),
        signalName: String(p.signalName),
        ebazPin: String(p.ebazPin),
        headerGroup: String(p.headerGroup || 'DATA1'),
        ioStandard: String(p.ioStandard || 'LVCMOS33'),
        direction: p.direction === 'in' || p.direction === 'inout' ? p.direction : 'out',
      })
      .run();
  }

  const updatedPins = db
    .select()
    .from(pinMappings)
    .where(eq(pinMappings.projectId, id))
    .all() as PinMapping[];

  const graphRow = db.select().from(projectGraphs).where(eq(projectGraphs.projectId, id)).get();
  const nodes: SchematicNode[] = graphRow ? JSON.parse(graphRow.nodesJson) : [];
  const edges: SchematicEdge[] = graphRow ? JSON.parse(graphRow.edgesJson) : [];

  db.update(projects)
    .set({ updatedAt: new Date().toISOString() })
    .where(eq(projects.id, id))
    .run();

  const codegen = generateAllCode(project, nodes, edges, updatedPins);
  res.json({ pins: updatedPins, codegen });
});

apiRouter.get('/projects/:id/codegen', (req, res) => {
  const id = Number(req.params.id);
  const project = db.select().from(projects).where(eq(projects.id, id)).get() as
    | ProjectRecord
    | undefined;
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const graphRow = db.select().from(projectGraphs).where(eq(projectGraphs.projectId, id)).get();
  const nodes: SchematicNode[] = graphRow ? JSON.parse(graphRow.nodesJson) : [];
  const edges: SchematicEdge[] = graphRow ? JSON.parse(graphRow.edgesJson) : [];
  const pins = db.select().from(pinMappings).where(eq(pinMappings.projectId, id)).all() as PinMapping[];

  res.json(generateAllCode(project, nodes, edges, pins));
});

apiRouter.post('/projects/:id/import-hwh', (req, res) => {
  const id = Number(req.params.id);
  const project = db.select().from(projects).where(eq(projects.id, id)).get() as
    | ProjectRecord
    | undefined;
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const { filename = 'design_1.hwh', content = '', base64Content = '' } = req.body ?? {};
  const graphRow = db.select().from(projectGraphs).where(eq(projectGraphs.projectId, id)).get();
  const nodes: SchematicNode[] = graphRow ? JSON.parse(graphRow.nodesJson) : [];
  const edges: SchematicEdge[] = graphRow ? JSON.parse(graphRow.edgesJson) : [];

  const lowerName = String(filename).toLowerCase();
  const isBit = lowerName.endsWith('.bit');

  let parsedLabel = String(filename).replace(/\.(hwh|bit|xml)$/i, '');
  let parsedSubtitle = '';
  let parsedBaseAddr = '0x43C80000';
  const detectedModules: string[] = [];

  if (isBit && base64Content) {
    // Parse authentic Xilinx .bit binary header fields (a=design, b=part, c=date, d=time, e=length)
    try {
      const buf = Buffer.from(String(base64Content), 'base64');
      const ascii = buf.subarray(0, Math.min(buf.length, 512)).toString('latin1');
      const partMatch = ascii.match(/(xc7z0[0-9a-z]+|7z0[0-9a-z]+)/i);
      const dateMatch = ascii.match(/\b20\d{2}\/\d{2}\/\d{2}\b/);
      const partStr = partMatch ? partMatch[1] : '7z010clg400';
      parsedSubtitle = `Bitstream (${partStr}${dateMatch ? ` • ${dateMatch[0]}` : ''})`;
      detectedModules.push(`${partStr} (${buf.length} bytes)`);
    } catch {
      parsedSubtitle = `Bitstream (${filename})`;
    }
  } else {
    // Parse Xilinx Vivado .hwh XML <MODULE> and <MEMRANGE> tags
    const xmlStr = String(content);
    const modRegex = /<MODULE[^>]*\bINSTANCE="([^"]+)"[^>]*\bMODTYPE="([^"]+)"/gi;
    let m: RegExpExecArray | null;
    while ((m = modRegex.exec(xmlStr)) !== null) {
      detectedModules.push(`${m[1]} (${m[2]})`);
    }
    if (detectedModules.length === 0) {
      const fallbackMatches = Array.from(xmlStr.matchAll(/INSTANCE="([^"]+)"/g)).map((x) => x[1]);
      detectedModules.push(...fallbackMatches);
    }
    const addrMatch = xmlStr.match(/BASEVALUE="(0x[0-9a-fA-F]+)"/i);
    if (addrMatch) {
      parsedBaseAddr = addrMatch[1];
    }
    if (detectedModules.length > 0) {
      parsedLabel = detectedModules[0].split(' ')[0];
      parsedSubtitle = `HWH (${detectedModules.length} IP • ${parsedBaseAddr})`;
    } else {
      parsedSubtitle = `HWH Core (${filename})`;
    }
  }

  const newNode: SchematicNode = {
    id: `imported_${Date.now().toString(36)}`,
    type: 'hwh_core',
    domain: 'pl',
    vlnv: 'user.org:ip:imported_hwh:1.0',
    instanceName: parsedLabel.slice(0, 24),
    label: parsedLabel.slice(0, 24),
    subtitle: parsedSubtitle,
    category: 'ip',
    headerTone: 'yellow',
    x: 96 + (nodes.length % 3) * 48,
    y: 96 + (nodes.length % 4) * 32,
    config: {
      baseAddress: parsedBaseAddr,
      clockFreqMhz: project.clockFreqMhz || 50,
    },
    pins: [
      { id: 's_axi', label: 's_axi', side: 'left', direction: 'in', signalType: 'axi_mm' },
      { id: 'm_axis', label: 'm_axis', side: 'right', direction: 'out', signalType: 'axi_stream' },
    ],
  };

  const nextNodes = [...nodes, newNode];
  if (graphRow) {
    db.update(projectGraphs)
      .set({ nodesJson: JSON.stringify(nextNodes) })
      .where(eq(projectGraphs.projectId, id))
      .run();
  }

  if (isBit && project.status === 'draft') {
    db.update(projects)
      .set({ status: 'bitstream_ready', updatedAt: new Date().toISOString() })
      .where(eq(projects.id, id))
      .run();
  }

  const pins = db.select().from(pinMappings).where(eq(pinMappings.projectId, id)).all() as PinMapping[];
  const codegen = generateAllCode(project, nextNodes, edges, pins);

  res.json({
    importedNode: newNode,
    nodes: nextNodes,
    codegen,
    detectedModules: detectedModules.slice(0, 12),
  });
});

apiRouter.post('/projects/:id/build/vivado', (req, res) => {
  const id = Number(req.params.id);
  const project = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const run = db
    .insert(buildRuns)
    .values({
      projectId: id,
      stage: 'vivado_bitstream',
      status: 'running',
      logsText: '',
      createdAt: new Date().toISOString(),
    })
    .returning()
    .get();

  if (project.toolchainMode === 'real') {
    void runRealVivadoBuild(run.id, id);
  } else {
    void runMockVivadoBuild(run.id, id);
  }
  res.status(202).json({ buildId: run.id, build: run });
});

apiRouter.post('/projects/:id/build/vitis', (req, res) => {
  const id = Number(req.params.id);
  const project = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const run = db
    .insert(buildRuns)
    .values({
      projectId: id,
      stage: 'vitis_elf',
      status: 'running',
      logsText: '',
      createdAt: new Date().toISOString(),
    })
    .returning()
    .get();

  if (project.toolchainMode === 'real') {
    void runRealVitisBuild(run.id, id);
  } else {
    void runMockVitisBuild(run.id, id);
  }
  res.status(202).json({ buildId: run.id, build: run });
});

apiRouter.post('/projects/:id/flash', (req, res) => {
  const id = Number(req.params.id);
  const project = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const rawT = req.body?.transport;
  const transport: 'uart' | 'ssh' | 'both' | 'jtag' =
    rawT === 'uart' || rawT === 'ssh' || rawT === 'jtag' ? rawT : 'both';

  const run = db
    .insert(buildRuns)
    .values({
      projectId: id,
      stage: 'flash_target',
      status: 'running',
      logsText: '',
      createdAt: new Date().toISOString(),
    })
    .returning()
    .get();

  if (project.toolchainMode === 'real') {
    void runRealFlashTarget(run.id, id, transport);
  } else {
    void runMockFlashTarget(run.id, id, transport === 'jtag' ? 'both' : transport);
  }
  res.status(202).json({ buildId: run.id, build: run });
});

apiRouter.get('/projects/:id/builds', (req, res) => {
  const id = Number(req.params.id);
  const builds = db
    .select()
    .from(buildRuns)
    .where(eq(buildRuns.projectId, id))
    .orderBy(desc(buildRuns.createdAt))
    .all();
  res.json(builds);
});

apiRouter.get('/builds/:buildId/stream', (req, res) => {
  const buildId = Number(req.params.buildId);
  const build = db.select().from(buildRuns).where(eq(buildRuns.id, buildId)).get();

  if (!build) {
    res.status(404).json({ error: 'Build run not found' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  // Replay existing buffered log lines
  const existingLines = build.logsText ? build.logsText.split('\n').filter(Boolean) : [];
  for (const line of existingLines) {
    res.write(`data: ${JSON.stringify({ buildId, line })}\n\n`);
  }

  if (build.status === 'success' || build.status === 'failed') {
    res.write(
      `data: ${JSON.stringify({
        buildId,
        status: build.status,
        artifactPath: build.artifactPath,
        durationMs: build.durationMs,
        done: true,
      })}\n\n`
    );
    res.end();
    return;
  }

  const onEvent = (evt: BuildLogEvent) => {
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
    if (evt.done) {
      cleanup();
      res.end();
    }
  };

  const cleanup = () => {
    buildBus.off(`build:${buildId}`, onEvent);
  };

  buildBus.on(`build:${buildId}`, onEvent);
  req.on('close', cleanup);
});
