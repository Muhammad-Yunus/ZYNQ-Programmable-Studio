import { and, desc, eq, ne } from 'drizzle-orm';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { db, sqlite } from './db';
import { buildRuns, pinMappings, projectGraphs, projects, projectVersions } from './db/schema';
import { buildTemplateGraph } from './db/seed';
import { buildBus, type BuildLogEvent } from './toolchain/buildBus';
import { generateAllCode } from './toolchain/codeGenerator';
import { runMockVitisBuild, runMockFlashTarget } from './toolchain/mockVitisRunner';
import { runMockVivadoBuild } from './toolchain/mockVivadoRunner';
import {
  getArtifactsBaseDir,
  getInstallLogPath,
  getInstallVerifyReport,
  getLogFilePath,
  getRecentInstallLogs,
  getRecentServerLogs,
  serverLog,
} from './logger';
import {
  computeProjectCacheStatus,
  getDefaultToolchainMode,
  getLocalToolchainStatus,
  invalidateVivadoCacheFiles,
  runRealFlashTarget,
  runRealVitisBuild,
  runRealVivadoBuild,
  scanJtagProbes,
  verifyLiveToolchain,
} from './toolchain/realToolchainRunner';
import {
  getDebugSymbols,
  getIlaInfo,
  runDebugControl,
  runDebugDiagnose,
  runDebugProbe,
  runIlaCapture,
} from './toolchain/debugRunner';
import { getBlockLibraryItem, getNodeDomain } from '../src/shared/blockTemplates';
import type {
  DebugControlAction,
  PinMapping,
  ProjectRecord,
  ProjectVersionRecord,
  ProjectVersionSource,
  SchematicEdge,
  SchematicNode,
} from '../src/shared/types';

export const apiRouter = express.Router();

function parseIdParam(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function findRunningBuild(projectId: number) {
  return db
    .select()
    .from(buildRuns)
    .where(and(eq(buildRuns.projectId, projectId), eq(buildRuns.status, 'running')))
    .orderBy(desc(buildRuns.createdAt))
    .get();
}

function resolveProjectArtifactDir(projectId: number): string | null {
  const baseDir = path.resolve(getArtifactsBaseDir());
  const targetDir = path.resolve(baseDir, String(projectId));
  if (!targetDir.startsWith(baseDir + path.sep)) {
    return null;
  }
  return targetDir;
}

const MAX_AUTO_VERSIONS_PER_PROJECT = 30;
const MAX_SNAPSHOT_NODES = 500;
const MAX_SNAPSHOT_EDGES = 1500;
const MAX_SNAPSHOT_PINS = 500;

function getTraceId(req: express.Request): string {
  return (req as express.Request & { traceId?: string }).traceId || 'no-trace';
}

function safeParseJsonArray<T>(
  raw: string | null | undefined,
  context: string,
  meta?: Record<string, unknown>
): { items: T[]; corrupted: boolean } {
  if (!raw) return { items: [], corrupted: false };
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      serverLog('WARN', 'JSON_PARSE', `${context}: expected array, got ${typeof parsed}`, meta);
      return { items: [], corrupted: true };
    }
    return { items: parsed as T[], corrupted: false };
  } catch (err) {
    serverLog('ERROR', 'JSON_PARSE', `${context}: malformed JSON (${(err as Error).message})`, meta);
    return { items: [], corrupted: true };
  }
}

function sanitizeNodes(raw: unknown[]): SchematicNode[] {
  const out: SchematicNode[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const n = item as Partial<SchematicNode>;
    if (typeof n.id !== 'string' || !n.id.trim() || typeof n.type !== 'string') continue;
    const nodeObj = item as SchematicNode;
    out.push({
      ...nodeObj,
      domain: getNodeDomain(nodeObj),
      vlnv: nodeObj.vlnv || getBlockLibraryItem(nodeObj.type)?.vlnv,
      pins: Array.isArray(nodeObj.pins) ? nodeObj.pins : [],
      config: nodeObj.config && typeof nodeObj.config === 'object' ? nodeObj.config : {},
    });
  }
  return out;
}

function sanitizeEdges(raw: unknown[]): SchematicEdge[] {
  const out: SchematicEdge[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Partial<SchematicEdge>;
    if (
      typeof e.id !== 'string' ||
      typeof e.source !== 'string' ||
      typeof e.target !== 'string' ||
      typeof e.sourceHandle !== 'string' ||
      typeof e.targetHandle !== 'string'
    ) {
      continue;
    }
    out.push(item as SchematicEdge);
  }
  return out;
}

function sanitizePins(
  raw: unknown[]
): Array<Omit<PinMapping, 'id' | 'projectId'>> {
  const out: Array<Omit<PinMapping, 'id' | 'projectId'>> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Partial<PinMapping>;
    if (!p.ebazPin || !p.signalName) continue;
    out.push({
      nodeId: String(p.nodeId || 'board_io'),
      signalName: String(p.signalName),
      ebazPin: String(p.ebazPin),
      headerGroup: String(p.headerGroup || 'DATA1') as PinMapping['headerGroup'],
      ioStandard: String(p.ioStandard || 'LVCMOS33'),
      direction: p.direction === 'in' || p.direction === 'inout' ? p.direction : 'out',
    });
  }
  return out;
}

function toVersionMetadata(row: typeof projectVersions.$inferSelect): ProjectVersionRecord {
  const source: ProjectVersionSource =
    row.source === 'auto_vivado' ||
    row.source === 'auto_vitis' ||
    row.source === 'auto_restore'
      ? row.source
      : 'manual';
  return {
    id: row.id,
    projectId: row.projectId,
    label: row.label,
    note: row.note,
    source,
    blockCount: row.blockCount,
    netCount: row.netCount,
    pinCount: row.pinCount,
    createdAt: row.createdAt,
  };
}

function createProjectSnapshot(
  projectId: number,
  label: string,
  note: string,
  source: ProjectVersionSource,
  traceId?: string
): ProjectVersionRecord {
  const tx = sqlite.transaction(() => {
    const graphRow = db
      .select()
      .from(projectGraphs)
      .where(eq(projectGraphs.projectId, projectId))
      .get();
    const { items: rawNodes } = safeParseJsonArray<unknown>(
      graphRow?.nodesJson,
      'createProjectSnapshot.nodesJson',
      { projectId, traceId }
    );
    const { items: rawEdges } = safeParseJsonArray<unknown>(
      graphRow?.edgesJson,
      'createProjectSnapshot.edgesJson',
      { projectId, traceId }
    );
    const nodes = sanitizeNodes(rawNodes);
    const edges = sanitizeEdges(rawEdges);
    const pins = db
      .select()
      .from(pinMappings)
      .where(eq(pinMappings.projectId, projectId))
      .all() as PinMapping[];
    const normalizedPins = sanitizePins(pins);

    const inserted = db
      .insert(projectVersions)
      .values({
        projectId,
        label: label.trim().slice(0, 100),
        note: note.trim().slice(0, 500),
        source,
        nodesJson: JSON.stringify(nodes),
        edgesJson: JSON.stringify(edges),
        pinsJson: JSON.stringify(normalizedPins),
        blockCount: nodes.length,
        netCount: edges.length,
        pinCount: normalizedPins.length,
        createdAt: new Date().toISOString(),
      })
      .returning()
      .get();

    let prunedCount = 0;
    if (source !== 'manual') {
      const autoRows = db
        .select({ id: projectVersions.id })
        .from(projectVersions)
        .where(and(eq(projectVersions.projectId, projectId), ne(projectVersions.source, 'manual')))
        .orderBy(desc(projectVersions.id))
        .all();
      for (const stale of autoRows.slice(MAX_AUTO_VERSIONS_PER_PROJECT)) {
        db.delete(projectVersions).where(eq(projectVersions.id, stale.id)).run();
        prunedCount += 1;
      }
    }

    return { record: toVersionMetadata(inserted), prunedCount };
  });

  const { record, prunedCount } = tx();
  serverLog('INFO', 'VERSION', `Created ${source} snapshot #${record.id} "${record.label}"`, {
    traceId,
    projectId,
    versionId: record.id,
    blocks: record.blockCount,
    nets: record.netCount,
    pins: record.pinCount,
    ...(prunedCount > 0 ? { prunedAutoSnapshots: prunedCount } : {}),
  });
  return record;
}

apiRouter.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'ZYNQ Programmable Studio Toolchain Backend' });
});

apiRouter.get('/toolchain/status', (_req, res) => {
  res.json(getLocalToolchainStatus());
});

apiRouter.post('/toolchain/jtag-scan', async (req, res) => {
  const hwServerUrl = typeof req.body?.jtagServer === 'string' ? req.body.jtagServer : 'tcp:127.0.0.1:3121';
  serverLog('INFO', 'JTAG_SCAN', `Scanning Xilinx JTAG probes on ${hwServerUrl}`);
  const result = await scanJtagProbes(hwServerUrl);
  if (!result.ok) {
    serverLog('WARN', 'JTAG_SCAN', `Scan returned ok=false: ${result.error || 'unknown'}`);
  }
  res.json(result);
});

apiRouter.post('/toolchain/verify', async (_req, res) => {
  serverLog('INFO', 'TOOLCHAIN_VERIFY', 'Starting on-demand live CLI & environment verification...');
  const result = await verifyLiveToolchain();
  res.json(result);
});

apiRouter.get('/diagnostics', (_req, res) => {
  const artifactsDir = getArtifactsBaseDir();
  let artifactsWritable = false;
  try {
    fs.mkdirSync(artifactsDir, { recursive: true });
    fs.accessSync(artifactsDir, fs.constants.W_OK);
    artifactsWritable = true;
  } catch {
    artifactsWritable = false;
  }
  const toolchain = getLocalToolchainStatus();
  res.json({
    platform: `${process.platform}-${process.arch}`,
    nodeVersion: process.version,
    pid: process.pid,
    uptimeSec: Math.round(process.uptime()),
    artifactsBaseDir: artifactsDir,
    artifactsWritable,
    windowsPathWarning:
      process.platform === 'win32' && artifactsDir.length > 90
        ? `Artifacts dir (${artifactsDir.length} chars) is long for Windows Vivado/Vitis; set ARTIFACTS_DIR=C:\\zynq_ws in .env.`
        : null,
    logFile: getLogFilePath(),
    installLogFile: getInstallLogPath(),
    installReport: getInstallVerifyReport(),
    toolchain,
    recentInstallLogs: getRecentInstallLogs(80),
    recentLogs: getRecentServerLogs(150),
  });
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
    jtagServer = 'tcp:127.0.0.1:3121',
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
      jtagServer: String(jtagServer),
      toolchainMode: getDefaultToolchainMode(),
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
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const traceId = getTraceId(req);
  const src = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!src) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const copyTx = sqlite.transaction(() => {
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
        jtagServer: src.jtagServer || 'tcp:127.0.0.1:3121',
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
    return copy;
  });

  const copy = copyTx();
  serverLog('INFO', 'WORKSPACE', `Duplicated project #${id} -> #${copy.id}`, {
    traceId,
    sourceProjectId: id,
    newProjectId: copy.id,
  });
  res.status(201).json(copy);
});

apiRouter.get('/projects/:id', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const traceId = getTraceId(req);
  const project = db.select().from(projects).where(eq(projects.id, id)).get() as
    | ProjectRecord
    | undefined;
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const graphRow = db.select().from(projectGraphs).where(eq(projectGraphs.projectId, id)).get();
  const { items: rawNodes } = safeParseJsonArray<unknown>(graphRow?.nodesJson, 'GET /projects/:id nodesJson', {
    projectId: id,
    traceId,
  });
  const { items: rawEdges } = safeParseJsonArray<unknown>(graphRow?.edgesJson, 'GET /projects/:id edgesJson', {
    projectId: id,
    traceId,
  });
  const nodes = sanitizeNodes(rawNodes);
  const edges = sanitizeEdges(rawEdges);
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
  const cacheStatus = computeProjectCacheStatus(id, project, codegen);

  res.json({
    project,
    nodes,
    edges,
    pins,
    builds,
    codegen,
    cacheStatus,
  });
});

apiRouter.patch('/projects/:id', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const traceId = getTraceId(req);
  const existing = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!existing) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const { name, description, sshHost, uartPort, jtagServer, clockFreqMhz, toolchainMode, status } = req.body ?? {};
  const parsedClock = clockFreqMhz !== undefined ? Number(clockFreqMhz) : existing.clockFreqMhz;
  const safeClock = Number.isFinite(parsedClock) && parsedClock > 0 && parsedClock <= 1000
    ? parsedClock
    : existing.clockFreqMhz;

  const updated = db
    .update(projects)
    .set({
      name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : existing.name,
      description: typeof description === 'string' ? description.slice(0, 1000) : existing.description,
      sshHost: typeof sshHost === 'string' ? sshHost.slice(0, 200) : existing.sshHost,
      uartPort: typeof uartPort === 'string' ? uartPort.slice(0, 200) : existing.uartPort,
      jtagServer:
        typeof jtagServer === 'string' && jtagServer.trim()
          ? jtagServer.trim().slice(0, 200)
          : existing.jtagServer,
      clockFreqMhz: safeClock,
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
  const { items: rawNodes } = safeParseJsonArray<unknown>(graphRow?.nodesJson, 'PATCH /projects/:id nodesJson', {
    projectId: id,
    traceId,
  });
  const { items: rawEdges } = safeParseJsonArray<unknown>(graphRow?.edgesJson, 'PATCH /projects/:id edgesJson', {
    projectId: id,
    traceId,
  });
  const nodes = sanitizeNodes(rawNodes);
  const edges = sanitizeEdges(rawEdges);
  const pins = db.select().from(pinMappings).where(eq(pinMappings.projectId, id)).all() as PinMapping[];

  const codegen = generateAllCode(updated, nodes, edges, pins);
  res.json({
    project: updated,
    codegen,
    cacheStatus: computeProjectCacheStatus(id, updated, codegen),
  });
});

apiRouter.delete('/projects/:id', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const existing = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!existing) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const running = findRunningBuild(id);
  if (running) {
    res.status(409).json({
      error: `Cannot delete project while build #${running.id} (${running.stage}) is still running.`,
    });
    return;
  }
  db.delete(projects).where(eq(projects.id, id)).run();
  const artifactDir = resolveProjectArtifactDir(id);
  if (artifactDir && fs.existsSync(artifactDir)) {
    try {
      fs.rmSync(artifactDir, { recursive: true, force: true });
    } catch (err) {
      serverLog('WARN', 'WORKSPACE', `Failed to remove artifact dir ${artifactDir}: ${(err as Error).message}`);
    }
  }
  res.json({ deleted: true, id });
});

apiRouter.put('/projects/:id/graph', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const traceId = getTraceId(req);
  const project = db.select().from(projects).where(eq(projects.id, id)).get() as
    | ProjectRecord
    | undefined;
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const rawNodes = req.body?.nodes;
  const rawEdges = req.body?.edges;
  if (!Array.isArray(rawNodes) || !Array.isArray(rawEdges)) {
    serverLog('WARN', 'GRAPH', 'Rejected PUT /graph with non-array payload', { traceId, projectId: id });
    res.status(400).json({ error: 'nodes and edges must be arrays.', traceId });
    return;
  }
  if (rawNodes.length > MAX_SNAPSHOT_NODES || rawEdges.length > MAX_SNAPSHOT_EDGES) {
    res.status(400).json({
      error: `Graph exceeds safety limit (max ${MAX_SNAPSHOT_NODES} blocks, ${MAX_SNAPSHOT_EDGES} nets).`,
      traceId,
    });
    return;
  }

  const nodes = sanitizeNodes(rawNodes);
  const edges = sanitizeEdges(rawEdges);
  const nodesJson = JSON.stringify(nodes);
  const edgesJson = JSON.stringify(edges);

  const saveTx = sqlite.transaction(() => {
    const existingGraph = db
      .select()
      .from(projectGraphs)
      .where(eq(projectGraphs.projectId, id))
      .get();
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
  });
  saveTx();

  const pins = db.select().from(pinMappings).where(eq(pinMappings.projectId, id)).all() as PinMapping[];
  const codegen = generateAllCode(project, nodes, edges, pins);
  serverLog('DEBUG', 'GRAPH', `Saved graph for project #${id}`, {
    traceId,
    projectId: id,
    blocks: nodes.length,
    nets: edges.length,
  });

  res.json({
    ok: true,
    codegen,
    cacheStatus: computeProjectCacheStatus(id, project, codegen),
  });
});

apiRouter.put('/projects/:id/pins', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const traceId = getTraceId(req);
  const project = db.select().from(projects).where(eq(projects.id, id)).get() as
    | ProjectRecord
    | undefined;
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const rawPins = req.body?.pins;
  if (!Array.isArray(rawPins)) {
    serverLog('WARN', 'PINS', 'Rejected PUT /pins with non-array payload', { traceId, projectId: id });
    res.status(400).json({ error: 'pins must be an array.', traceId });
    return;
  }
  if (rawPins.length > MAX_SNAPSHOT_PINS) {
    res.status(400).json({ error: `Pin list exceeds safety limit (max ${MAX_SNAPSHOT_PINS}).`, traceId });
    return;
  }

  const cleanedPins = sanitizePins(rawPins);
  const savePinsTx = sqlite.transaction(() => {
    db.delete(pinMappings).where(eq(pinMappings.projectId, id)).run();
    for (const p of cleanedPins) {
      db.insert(pinMappings)
        .values({
          projectId: id,
          nodeId: p.nodeId,
          signalName: p.signalName,
          ebazPin: p.ebazPin,
          headerGroup: p.headerGroup,
          ioStandard: p.ioStandard,
          direction: p.direction,
        })
        .run();
    }
    db.update(projects)
      .set({ updatedAt: new Date().toISOString() })
      .where(eq(projects.id, id))
      .run();
  });
  savePinsTx();

  const updatedPins = db
    .select()
    .from(pinMappings)
    .where(eq(pinMappings.projectId, id))
    .all() as PinMapping[];

  const graphRow = db.select().from(projectGraphs).where(eq(projectGraphs.projectId, id)).get();
  const { items: rawNodes } = safeParseJsonArray<unknown>(graphRow?.nodesJson, 'PUT /pins nodesJson', {
    projectId: id,
    traceId,
  });
  const { items: rawEdges } = safeParseJsonArray<unknown>(graphRow?.edgesJson, 'PUT /pins edgesJson', {
    projectId: id,
    traceId,
  });
  const nodes = sanitizeNodes(rawNodes);
  const edges = sanitizeEdges(rawEdges);
  const codegen = generateAllCode(project, nodes, edges, updatedPins);

  serverLog('INFO', 'PINS', `Saved pin mappings for project #${id}`, {
    traceId,
    projectId: id,
    pins: updatedPins.length,
  });
  res.json({
    pins: updatedPins,
    codegen,
    cacheStatus: computeProjectCacheStatus(id, project, codegen),
  });
});

apiRouter.get('/projects/:id/codegen', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const traceId = getTraceId(req);
  const project = db.select().from(projects).where(eq(projects.id, id)).get() as
    | ProjectRecord
    | undefined;
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const graphRow = db.select().from(projectGraphs).where(eq(projectGraphs.projectId, id)).get();
  const { items: rawNodes } = safeParseJsonArray<unknown>(graphRow?.nodesJson, 'GET /codegen nodesJson', {
    projectId: id,
    traceId,
  });
  const { items: rawEdges } = safeParseJsonArray<unknown>(graphRow?.edgesJson, 'GET /codegen edgesJson', {
    projectId: id,
    traceId,
  });
  const nodes = sanitizeNodes(rawNodes);
  const edges = sanitizeEdges(rawEdges);
  const pins = db.select().from(pinMappings).where(eq(pinMappings.projectId, id)).all() as PinMapping[];

  res.json(generateAllCode(project, nodes, edges, pins));
});

apiRouter.post('/projects/:id/import-hwh', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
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
  const projSafe = project.name.replace(/[^a-zA-Z0-9_]/g, '_');
  const artifactDir = resolveProjectArtifactDir(id);
  if (!artifactDir) {
    res.status(400).json({ error: 'Invalid artifact directory path.' });
    return;
  }
  const buildDir = path.resolve(artifactDir, 'build');
  if (!buildDir.startsWith(artifactDir + path.sep)) {
    res.status(400).json({ error: 'Invalid build directory path.' });
    return;
  }
  fs.mkdirSync(buildDir, { recursive: true });

  let parsedLabel = String(filename).replace(/\.(hwh|bit|xml)$/i, '');
  let parsedSubtitle = '';
  let parsedBaseAddr = '0x43C80000';
  const detectedModules: string[] = [];
  let savedArtifactPath: string | null = null;

  if (isBit && base64Content) {
    // Decode full Xilinx .bit binary, validate header/sync, and persist to build/<projSafe>.bit
    const buf = Buffer.from(String(base64Content), 'base64');
    if (buf.length < 64) {
      res.status(400).json({ error: 'Uploaded .bit file is empty or too small.' });
      return;
    }
    const syncWordIdx = buf.indexOf(Buffer.from([0xaa, 0x99, 0x55, 0x66]));
    const ascii = buf.subarray(0, Math.min(buf.length, 1024)).toString('latin1');
    const partMatch = ascii.match(/(xc7z0[0-9a-z]+|7z0[0-9a-z]+)/i);
    if (syncWordIdx === -1 && !partMatch) {
      res.status(400).json({ error: 'Invalid Xilinx .bit file: missing sync word (0xAA995566) and Zynq header.' });
      return;
    }

    const bitTargetPath = path.join(buildDir, `${projSafe}.bit`);
    fs.writeFileSync(bitTargetPath, buf);
    savedArtifactPath = `build/${projSafe}.bit`;

    const dateMatch = ascii.match(/\b20\d{2}\/\d{2}\/\d{2}\b/);
    const partStr = partMatch ? partMatch[1] : '7z010clg400';
    const sizeKb = (buf.length / 1024).toFixed(0);
    parsedSubtitle = `Bitstream (${partStr}${dateMatch ? ` • ${dateMatch[0]}` : ''} • ${sizeKb} KB)`;
    detectedModules.push(`${partStr} (${buf.length.toLocaleString()} bytes -> ${savedArtifactPath})`);
  } else {
    // Parse Xilinx Vivado .hwh XML <MODULE> and <MEMRANGE> tags regardless of attribute order
    const xmlStr = String(content);
    if (!xmlStr.trim()) {
      res.status(400).json({ error: 'Uploaded .hwh/.xml file is empty.' });
      return;
    }
    const hwhTargetPath = path.join(buildDir, `${projSafe}.hwh`);
    fs.writeFileSync(hwhTargetPath, xmlStr, 'utf8');
    savedArtifactPath = `build/${projSafe}.hwh`;

    const modTagRegex = /<MODULE\b([^>]*)>/gi;
    const parsedModules: Array<{ inst: string; modType: string }> = [];
    let tagMatch: RegExpExecArray | null;
    while ((tagMatch = modTagRegex.exec(xmlStr)) !== null) {
      const attrs = tagMatch[1];
      const instMatch = attrs.match(/\bINSTANCE="([^"]+)"/i);
      const typeMatch = attrs.match(/\bMODTYPE="([^"]+)"/i);
      if (instMatch && typeMatch) {
        parsedModules.push({ inst: instMatch[1], modType: typeMatch[1] });
        detectedModules.push(`${instMatch[1]} (${typeMatch[1]})`);
      }
    }
    if (detectedModules.length === 0) {
      const fallbackMatches = Array.from(xmlStr.matchAll(/\bINSTANCE="([^"]+)"/g)).map((x) => x[1]);
      detectedModules.push(...fallbackMatches);
    }

    const memMatch = xmlStr.match(/<MEMRANGE\b[^>]*\bBASEVALUE="(0x[0-9a-fA-F]+)"/i) ||
      xmlStr.match(/\bBASEVALUE="(0x[0-9a-fA-F]+)"/i);
    if (memMatch) {
      parsedBaseAddr = memMatch[1];
    }

    const primaryPlMod = parsedModules.find((m) => !/processing_system7/i.test(m.modType)) || parsedModules[0];
    if (primaryPlMod) {
      parsedLabel = primaryPlMod.inst;
      parsedSubtitle = `HWH (${detectedModules.length} IP • ${parsedBaseAddr})`;
    } else if (detectedModules.length > 0) {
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
      { id: 's_axis', label: 's_axis', side: 'left', direction: 'in', signalType: 'axi_stream' },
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

  let latestProject = project;
  if (isBit) {
    invalidateVivadoCacheFiles(id);
    latestProject = db
      .update(projects)
      .set({ status: 'bitstream_ready', updatedAt: new Date().toISOString() })
      .where(eq(projects.id, id))
      .returning()
      .get() as ProjectRecord;
  } else {
    latestProject = db
      .update(projects)
      .set({ updatedAt: new Date().toISOString() })
      .where(eq(projects.id, id))
      .returning()
      .get() as ProjectRecord;
  }

  const pins = db.select().from(pinMappings).where(eq(pinMappings.projectId, id)).all() as PinMapping[];
  const codegen = generateAllCode(latestProject, nextNodes, edges, pins);

  res.json({
    importedNode: newNode,
    nodes: nextNodes,
    project: latestProject,
    codegen,
    cacheStatus: computeProjectCacheStatus(id, latestProject, codegen),
    savedArtifactPath,
    detectedModules: detectedModules.slice(0, 12),
  });
});

apiRouter.post('/projects/:id/build/vivado', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const project = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const active = findRunningBuild(id);
  if (active) {
    res.status(409).json({
      error: `Another job is already running on this project (build #${active.id}: ${active.stage}). Wait for it to finish before starting a new Vivado build.`,
      activeBuildId: active.id,
    });
    return;
  }

  const forceRebuild = Boolean(req.body?.forceRebuild);
  const initialLog = forceRebuild
    ? `[INFO] Vivado Full Rebuild queued for ${project.name} (${project.toolchainMode} mode) — bypassing cache & regenerating from scratch...`
    : `[INFO] Vivado Bitstream build queued for ${project.name} (${project.toolchainMode} mode) — generating workspace files & running preflight checks...`;
  const run = db
    .insert(buildRuns)
    .values({
      projectId: id,
      stage: 'vivado_bitstream',
      status: 'running',
      logsText: initialLog,
      createdAt: new Date().toISOString(),
    })
    .returning()
    .get();

  try {
    createProjectSnapshot(
      id,
      `Auto: Before Vivado Build #${run.id}${forceRebuild ? ' (Full)' : ''}`,
      forceRebuild
        ? 'Automatic snapshot captured when starting forced full Vivado rebuild.'
        : 'Automatic snapshot captured when starting Vivado bitstream synthesis.',
      'auto_vivado',
      getTraceId(req)
    );
  } catch (err) {
    serverLog('WARN', 'VERSION', `Auto-snapshot skipped for build #${run.id}: ${(err as Error).message}`);
  }

  serverLog('INFO', 'BUILD', `Queued Vivado build #${run.id}`, {
    traceId: getTraceId(req),
    projectId: id,
    mode: project.toolchainMode,
    forceRebuild,
  });
  setTimeout(() => {
    const job =
      project.toolchainMode === 'real'
        ? runRealVivadoBuild(run.id, id, { forceRebuild })
        : runMockVivadoBuild(run.id, id, { forceRebuild });
    job.catch((err: unknown) => {
      serverLog('ERROR', 'BUILD', `Uncaught error in Vivado build #${run.id}: ${(err as Error).message}`, {
        projectId: id,
      });
    });
  }, 25);
  res.status(202).json({ buildId: run.id, build: run });
});

apiRouter.post('/projects/:id/build/vitis', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const project = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const active = findRunningBuild(id);
  if (active) {
    res.status(409).json({
      error: `Another job is already running on this project (build #${active.id}: ${active.stage}). Wait for it to finish before starting a new SDK build.`,
      activeBuildId: active.id,
    });
    return;
  }

  const initialLog = `[INFO] SDK (C/C++ FreeRTOS) build queued for ${project.name} (${project.toolchainMode} mode) — generating workspace files & running preflight checks...`;
  const run = db
    .insert(buildRuns)
    .values({
      projectId: id,
      stage: 'vitis_elf',
      status: 'running',
      logsText: initialLog,
      createdAt: new Date().toISOString(),
    })
    .returning()
    .get();

  try {
    createProjectSnapshot(
      id,
      `Auto: Before SDK Build #${run.id}`,
      'Automatic snapshot captured when starting C/C++ FreeRTOS SDK build.',
      'auto_vitis',
      getTraceId(req)
    );
  } catch (err) {
    serverLog('WARN', 'VERSION', `Auto-snapshot skipped for SDK build #${run.id}: ${(err as Error).message}`);
  }

  serverLog('INFO', 'BUILD', `Queued Vitis build #${run.id}`, {
    traceId: getTraceId(req),
    projectId: id,
    mode: project.toolchainMode,
  });
  setTimeout(() => {
    const job =
      project.toolchainMode === 'real'
        ? runRealVitisBuild(run.id, id)
        : runMockVitisBuild(run.id, id);
    job.catch((err: unknown) => {
      serverLog('ERROR', 'BUILD', `Uncaught error in Vitis build #${run.id}: ${(err as Error).message}`, {
        projectId: id,
      });
    });
  }, 25);
  res.status(202).json({ buildId: run.id, build: run });
});

apiRouter.post('/projects/:id/flash', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const project = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const active = findRunningBuild(id);
  if (active) {
    res.status(409).json({
      error: `Another job is already running on this project (build #${active.id}: ${active.stage}). Wait for it to finish before flashing.`,
      activeBuildId: active.id,
    });
    return;
  }

  const rawT = req.body?.transport;
  const transport: 'jtag_pl' | 'jtag_all' | 'jtag' | 'uart' | 'ssh' | 'both' =
    rawT === 'jtag_pl' ||
    rawT === 'jtag_all' ||
    rawT === 'jtag' ||
    rawT === 'uart' ||
    rawT === 'ssh' ||
    rawT === 'both'
      ? rawT
      : 'jtag_all';

  const initialLog = `[INFO] Target flash (${transport}) queued for ${project.name} (${project.toolchainMode} mode) — preparing scripts & JTAG preflight...`;
  const run = db
    .insert(buildRuns)
    .values({
      projectId: id,
      stage: 'flash_target',
      status: 'running',
      logsText: initialLog,
      createdAt: new Date().toISOString(),
    })
    .returning()
    .get();

  serverLog('INFO', 'FLASH', `Queued target flash #${run.id}`, {
    traceId: getTraceId(req),
    projectId: id,
    transport,
    jtagServer: project.jtagServer,
    mode: project.toolchainMode,
  });
  setTimeout(() => {
    const job =
      project.toolchainMode === 'real'
        ? runRealFlashTarget(run.id, id, transport)
        : runMockFlashTarget(run.id, id, transport);
    job.catch((err: unknown) => {
      serverLog('ERROR', 'FLASH', `Uncaught error in flash #${run.id}: ${(err as Error).message}`, {
        projectId: id,
      });
    });
  }, 25);
  res.status(202).json({ buildId: run.id, build: run });
});

apiRouter.get('/projects/:id/builds', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const builds = db
    .select()
    .from(buildRuns)
    .where(eq(buildRuns.projectId, id))
    .orderBy(desc(buildRuns.createdAt))
    .all();
  res.json(builds);
});

apiRouter.get('/projects/:id/versions', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const project = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const rows = db
    .select()
    .from(projectVersions)
    .where(eq(projectVersions.projectId, id))
    .orderBy(desc(projectVersions.id))
    .all();
  res.json(rows.map(toVersionMetadata));
});

apiRouter.post('/projects/:id/versions', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const traceId = getTraceId(req);
  const project = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const rawLabel = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
  const rawNote = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  if (!rawLabel) {
    res.status(400).json({ error: 'Version label is required.', traceId });
    return;
  }
  try {
    const saved = createProjectSnapshot(id, rawLabel, rawNote, 'manual', traceId);
    res.status(201).json(saved);
  } catch (err) {
    serverLog('ERROR', 'VERSION', `Failed to save manual snapshot for project #${id}: ${(err as Error).message}`, {
      traceId,
      projectId: id,
    });
    res.status(500).json({ error: 'Failed to save version snapshot.', traceId });
  }
});

apiRouter.post('/projects/:id/versions/:versionId/restore', (req, res) => {
  const id = parseIdParam(req.params.id);
  const versionId = parseIdParam(req.params.versionId);
  if (!id || !versionId) {
    res.status(400).json({ error: 'Invalid project or version ID' });
    return;
  }
  const traceId = getTraceId(req);
  const project = db.select().from(projects).where(eq(projects.id, id)).get() as
    | ProjectRecord
    | undefined;
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const active = findRunningBuild(id);
  if (active) {
    serverLog('WARN', 'VERSION', `Blocked restore of version #${versionId} while build #${active.id} is running`, {
      traceId,
      projectId: id,
      versionId,
      activeBuildId: active.id,
      activeStage: active.stage,
    });
    res.status(409).json({
      error: `Cannot restore a version while build #${active.id} (${active.stage}) is still running.`,
      traceId,
    });
    return;
  }
  const versionRow = db
    .select()
    .from(projectVersions)
    .where(and(eq(projectVersions.id, versionId), eq(projectVersions.projectId, id)))
    .get();
  if (!versionRow) {
    res.status(404).json({ error: 'Version snapshot not found', traceId });
    return;
  }

  let parsedNodes: SchematicNode[];
  let parsedEdges: SchematicEdge[];
  let parsedPins: Array<Omit<PinMapping, 'id' | 'projectId'>>;
  try {
    const rawNodes = JSON.parse(versionRow.nodesJson);
    const rawEdges = JSON.parse(versionRow.edgesJson);
    const rawPins = JSON.parse(versionRow.pinsJson);
    if (!Array.isArray(rawNodes) || !Array.isArray(rawEdges) || !Array.isArray(rawPins)) {
      throw new Error('Snapshot payload is not an array');
    }
    parsedNodes = sanitizeNodes(rawNodes);
    parsedEdges = sanitizeEdges(rawEdges);
    parsedPins = sanitizePins(rawPins);
  } catch (err) {
    serverLog('ERROR', 'VERSION', `Snapshot #${versionId} is corrupted: ${(err as Error).message}`, {
      traceId,
      projectId: id,
      versionId,
    });
    res.status(500).json({ error: 'Snapshot data is corrupted and cannot be restored.', traceId });
    return;
  }

  const createBackup = req.body?.createBackup !== false;
  let backupVersion: ProjectVersionRecord | null = null;
  let updatedProject: ProjectRecord;
  try {
    const atomicRestore = sqlite.transaction(() => {
      if (createBackup) {
        const curGraph = db
          .select()
          .from(projectGraphs)
          .where(eq(projectGraphs.projectId, id))
          .get();
        const { items: curRawNodes } = safeParseJsonArray<unknown>(curGraph?.nodesJson, 'restore.backup.nodesJson', {
          projectId: id,
          traceId,
        });
        const { items: curRawEdges } = safeParseJsonArray<unknown>(curGraph?.edgesJson, 'restore.backup.edgesJson', {
          projectId: id,
          traceId,
        });
        const curNodes = sanitizeNodes(curRawNodes);
        const curEdges = sanitizeEdges(curRawEdges);
        const curPins = sanitizePins(
          db.select().from(pinMappings).where(eq(pinMappings.projectId, id)).all()
        );
        const bkpRow = db
          .insert(projectVersions)
          .values({
            projectId: id,
            label: `Auto: Before restoring "${versionRow.label.slice(0, 48)}"`.slice(0, 100),
            note: 'Safety backup saved automatically right before restoring an earlier version.',
            source: 'auto_restore',
            nodesJson: JSON.stringify(curNodes),
            edgesJson: JSON.stringify(curEdges),
            pinsJson: JSON.stringify(curPins),
            blockCount: curNodes.length,
            netCount: curEdges.length,
            pinCount: curPins.length,
            createdAt: new Date().toISOString(),
          })
          .returning()
          .get();
        backupVersion = toVersionMetadata(bkpRow);

        const autoRows = db
          .select({ id: projectVersions.id })
          .from(projectVersions)
          .where(and(eq(projectVersions.projectId, id), ne(projectVersions.source, 'manual')))
          .orderBy(desc(projectVersions.id))
          .all();
        for (const stale of autoRows.slice(MAX_AUTO_VERSIONS_PER_PROJECT)) {
          db.delete(projectVersions).where(eq(projectVersions.id, stale.id)).run();
        }
      }

      const existingGraph = db
        .select()
        .from(projectGraphs)
        .where(eq(projectGraphs.projectId, id))
        .get();
      const nodesJson = JSON.stringify(parsedNodes);
      const edgesJson = JSON.stringify(parsedEdges);
      if (existingGraph) {
        db.update(projectGraphs)
          .set({ nodesJson, edgesJson })
          .where(eq(projectGraphs.projectId, id))
          .run();
      } else {
        db.insert(projectGraphs).values({ projectId: id, nodesJson, edgesJson }).run();
      }

      db.delete(pinMappings).where(eq(pinMappings.projectId, id)).run();
      for (const p of parsedPins) {
        db.insert(pinMappings)
          .values({
            projectId: id,
            nodeId: p.nodeId,
            signalName: p.signalName,
            ebazPin: p.ebazPin,
            headerGroup: p.headerGroup,
            ioStandard: p.ioStandard,
            direction: p.direction,
          })
          .run();
      }

      return db
        .update(projects)
        .set({ updatedAt: new Date().toISOString() })
        .where(eq(projects.id, id))
        .returning()
        .get() as ProjectRecord;
    });

    updatedProject = atomicRestore();
  } catch (err) {
    serverLog('ERROR', 'VERSION', `Atomic restore failed for version #${versionId}: ${(err as Error).message}`, {
      traceId,
      projectId: id,
      versionId,
    });
    res.status(500).json({ error: 'Restore transaction failed; existing project state was preserved.', traceId });
    return;
  }

  const restoredPins = db
    .select()
    .from(pinMappings)
    .where(eq(pinMappings.projectId, id))
    .all() as PinMapping[];
  const codegen = generateAllCode(updatedProject, parsedNodes, parsedEdges, restoredPins);

  serverLog('INFO', 'VERSION', `Restored snapshot #${versionId} "${versionRow.label}"`, {
    traceId,
    projectId: id,
    versionId,
    backupVersionId: (backupVersion as ProjectVersionRecord | null)?.id ?? null,
    blocks: parsedNodes.length,
    nets: parsedEdges.length,
    pins: restoredPins.length,
  });

  res.json({
    restoredVersion: toVersionMetadata(versionRow),
    backupVersion,
    project: updatedProject,
    nodes: parsedNodes,
    edges: parsedEdges,
    pins: restoredPins,
    codegen,
    cacheStatus: computeProjectCacheStatus(id, updatedProject, codegen),
  });
});

apiRouter.delete('/projects/:id/versions/:versionId', (req, res) => {
  const id = parseIdParam(req.params.id);
  const versionId = parseIdParam(req.params.versionId);
  if (!id || !versionId) {
    res.status(400).json({ error: 'Invalid project or version ID' });
    return;
  }
  const traceId = getTraceId(req);
  const existing = db
    .select({ id: projectVersions.id, label: projectVersions.label })
    .from(projectVersions)
    .where(and(eq(projectVersions.id, versionId), eq(projectVersions.projectId, id)))
    .get();
  if (!existing) {
    res.status(404).json({ error: 'Version snapshot not found', traceId });
    return;
  }
  db.delete(projectVersions).where(eq(projectVersions.id, versionId)).run();
  serverLog('INFO', 'VERSION', `Deleted snapshot #${versionId} "${existing.label}"`, {
    traceId,
    projectId: id,
    versionId,
  });
  res.json({ deleted: true, id: versionId });
});

apiRouter.get('/builds/:buildId/stream', (req, res) => {
  const buildId = parseIdParam(req.params.buildId);
  if (!buildId) {
    res.status(400).json({ error: 'Invalid build ID' });
    return;
  }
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

// ==================== VISUAL PL + PS DEBUGGER & ILA ROUTES ====================

function loadDebugProjectContext(id: number): { project: ProjectRecord; nodes: SchematicNode[] } | null {
  const project = db.select().from(projects).where(eq(projects.id, id)).get() as ProjectRecord | undefined;
  if (!project) return null;
  const graphRow = db.select().from(projectGraphs).where(eq(projectGraphs.projectId, id)).get();
  const { items: rawNodes } = safeParseJsonArray<unknown>(graphRow?.nodesJson, 'DEBUG nodesJson', { projectId: id });
  return { project, nodes: sanitizeNodes(rawNodes) };
}

apiRouter.post('/projects/:id/debug/diagnose', async (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const active = findRunningBuild(id);
  if (active && active.stage === 'flash_target') {
    res.status(409).json({ error: `Cannot diagnose while flash #${active.id} is actively using JTAG.` });
    return;
  }
  const ctx = loadDebugProjectContext(id);
  if (!ctx) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const result = await runDebugDiagnose(id, ctx.project, ctx.nodes);
    serverLog(result.ok ? 'INFO' : 'WARN', 'DEBUG', `Diagnose completed for project #${id} (cpu=${result.cpuState})`, {
      traceId: getTraceId(req),
      projectId: id,
    });
    res.json(result);
  } catch (err) {
    serverLog('ERROR', 'DEBUG', `Diagnose failed: ${(err as Error).message}`, { projectId: id, traceId: getTraceId(req) });
    res.status(500).json({ error: `Debug diagnose error: ${(err as Error).message}` });
  }
});

apiRouter.post('/projects/:id/debug/probe', async (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const active = findRunningBuild(id);
  if (active && active.stage === 'flash_target') {
    res.status(409).json({ error: `Cannot probe while flash #${active.id} is actively using JTAG.` });
    return;
  }
  const ctx = loadDebugProjectContext(id);
  if (!ctx) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const result = await runDebugProbe(id, ctx.project, ctx.nodes, {
      nodeId: typeof req.body?.nodeId === 'string' ? req.body.nodeId : undefined,
      address: typeof req.body?.address === 'string' ? req.body.address : undefined,
      wordCount: typeof req.body?.wordCount === 'number' ? req.body.wordCount : undefined,
    });
    res.json(result);
  } catch (err) {
    serverLog('ERROR', 'DEBUG', `Probe failed: ${(err as Error).message}`, { projectId: id, traceId: getTraceId(req) });
    res.status(500).json({ error: `Debug probe error: ${(err as Error).message}` });
  }
});

apiRouter.get('/projects/:id/debug/symbols', async (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const ctx = loadDebugProjectContext(id);
  if (!ctx) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    res.json(await getDebugSymbols(id, ctx.project, ctx.nodes));
  } catch (err) {
    res.status(500).json({ error: `Failed to read ELF symbols: ${(err as Error).message}` });
  }
});

apiRouter.post('/projects/:id/debug/control', async (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const allowedActions: DebugControlAction[] = [
    'pause',
    'continue',
    'step_block',
    'reset_run',
    'set_breakpoints',
    'clear_breakpoints',
  ];
  const action = req.body?.action as DebugControlAction;
  if (!allowedActions.includes(action)) {
    res.status(400).json({ error: 'Invalid debug control action.' });
    return;
  }
  const active = findRunningBuild(id);
  if (active && active.stage === 'flash_target') {
    res.status(409).json({ error: `Cannot control CPU while flash #${active.id} is actively using JTAG.` });
    return;
  }
  const ctx = loadDebugProjectContext(id);
  if (!ctx) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const result = await runDebugControl(id, ctx.project, ctx.nodes, action, {
      symbol: typeof req.body?.symbol === 'string' ? req.body.symbol : undefined,
      breakpoints: Array.isArray(req.body?.breakpoints) ? req.body.breakpoints.map(String) : undefined,
    });
    res.json(result);
  } catch (err) {
    serverLog('ERROR', 'DEBUG', `Control ${action} failed: ${(err as Error).message}`, { projectId: id });
    res.status(500).json({ error: `Debug control error: ${(err as Error).message}` });
  }
});

apiRouter.get('/projects/:id/debug/ila/info', (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const ctx = loadDebugProjectContext(id);
  if (!ctx) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  res.json(getIlaInfo(id, ctx.project, ctx.nodes));
});

apiRouter.post('/projects/:id/debug/ila/capture', async (req, res) => {
  const id = parseIdParam(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const active = findRunningBuild(id);
  if (active && (active.stage === 'flash_target' || active.stage === 'vivado_bitstream')) {
    res.status(409).json({ error: `Cannot capture ILA while build #${active.id} (${active.stage}) is running.` });
    return;
  }
  const ctx = loadDebugProjectContext(id);
  if (!ctx) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const result = await runIlaCapture(id, ctx.project, {
      triggerProbe: typeof req.body?.triggerProbe === 'string' ? req.body.triggerProbe : undefined,
      operator: typeof req.body?.operator === 'string' ? req.body.operator : undefined,
      triggerValue: typeof req.body?.triggerValue === 'string' ? req.body.triggerValue : undefined,
    });
    res.json(result);
  } catch (err) {
    serverLog('ERROR', 'DEBUG_ILA', `ILA capture failed: ${(err as Error).message}`, { projectId: id });
    res.status(500).json({ error: `ILA capture error: ${(err as Error).message}` });
  }
});

// Ensure unknown /api/* routes always return structured JSON (never raw Express HTML 404)
apiRouter.use((req, res) => {
  const traceId = getTraceId(req);
  serverLog('WARN', 'API_404', `Endpoint not found: ${req.method} /api${req.path}`, { traceId });
  res.status(404).json({
    error: `API endpoint not found: ${req.method} /api${req.path}`,
    traceId,
  });
});
