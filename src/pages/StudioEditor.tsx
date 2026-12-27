import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Spinner } from '@fluentui/react-components';
import {
  Branch16Regular,
  ChevronDown16Regular,
  ChevronUp16Regular,
  Code16Regular,
  Dismiss16Regular,
  Settings20Regular,
} from '@fluentui/react-icons';
import { api } from '../api/client';
import BlockLibraryDrawer from '../components/BlockLibraryDrawer';
import BoardPinoutPanel from '../components/BoardPinoutPanel';
import CodePanel, { type CodeFileTab } from '../components/CodePanel';
import PropertiesPanel, { type NodeInspectorTab } from '../components/PropertiesPanel';
import SchematicCanvas from '../components/SchematicCanvas';
import StudioShell, { type RailSection, type ViewMode } from '../components/StudioShell';
import TargetSettingsPanel from '../components/TargetSettingsPanel';
import TerminalPanel, { type TerminalTab } from '../components/TerminalPanel';
import VersionHistoryPanel from '../components/VersionHistoryPanel';
import { createNodeFromLibrary, type BlockLibraryItem } from '../shared/blockTemplates';
import { buildDefaultPinsForNode } from '../shared/ioPinSpecs';
import type {
  BuildCacheStatus,
  BuildRunRecord,
  CodegenBundle,
  DebugBlockHealth,
  DebugProbeResponse,
  PinMapping,
  ProjectRecord,
  ProjectVersionRecord,
  SchematicEdge,
  SchematicNode,
} from '../shared/types';

type RightPanelTab = 'pinout' | 'properties' | 'code';

interface EditorSnapshot {
  nodes: SchematicNode[];
  edges: SchematicEdge[];
  pins: PinMapping[];
}

const MAX_UNDO_HISTORY = 60;
const COALESCE_WINDOW_MS = 700;

function cloneSnapshot(
  nodes: SchematicNode[],
  edges: SchematicEdge[],
  pins: PinMapping[]
): EditorSnapshot {
  return {
    nodes: JSON.parse(JSON.stringify(nodes)) as SchematicNode[],
    edges: JSON.parse(JSON.stringify(edges)) as SchematicEdge[],
    pins: JSON.parse(JSON.stringify(pins)) as PinMapping[],
  };
}

export default function StudioEditor() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const projectId = Number(id);

  const [allProjects, setAllProjects] = useState<ProjectRecord[]>([]);
  const [project, setProject] = useState<ProjectRecord | null>(null);
  const [nodes, setNodes] = useState<SchematicNode[]>([]);
  const [edges, setEdges] = useState<SchematicEdge[]>([]);
  const [pins, setPins] = useState<PinMapping[]>([]);
  const [builds, setBuilds] = useState<BuildRunRecord[]>([]);
  const [versions, setVersions] = useState<ProjectVersionRecord[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [focusSaveVersionSeq, setFocusSaveVersionSeq] = useState(0);
  const [codegen, setCodegen] = useState<CodegenBundle | null>(null);
  const [cacheStatus, setCacheStatus] = useState<BuildCacheStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 });

  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [rightTab, setRightTab] = useState<RightPanelTab>('code');
  const [activeRail, setActiveRail] = useState<RailSection>('graph');
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [versionsModalOpen, setVersionsModalOpen] = useState(false);
  const [libraryCollapsed, setLibraryCollapsed] = useState(false);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [propsCollapsed, setPropsCollapsed] = useState(false);
  const [requestedInspectorTab, setRequestedInspectorTab] = useState<{ tab: NodeInspectorTab; seq: number } | null>(null);
  const [requestedCodeTab, setRequestedCodeTab] = useState<{ tab: CodeFileTab; seq: number } | null>(null);

  const [terminalTab, setTerminalTab] = useState<TerminalTab>('build');
  const [terminalCollapsed, setTerminalCollapsed] = useState(false);
  const [buildLogs, setBuildLogs] = useState<string[]>([]);
  const [outputNotes, setOutputNotes] = useState<string[]>([]);
  const [isBuildRunning, setIsBuildRunning] = useState(false);
  const [activeBuildStage, setActiveBuildStage] = useState<
    'vivado' | 'vitis' | 'jtag_pl' | 'jtag_all' | null
  >(null);
  const [serialConnected, setSerialConnected] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [rightWidth, setRightWidth] = useState(540);
  const [isResizingRight, setIsResizingRight] = useState(false);
  const [debugBlockHealth, setDebugBlockHealth] = useState<Record<string, DebugBlockHealth>>({});
  const [debugHaltedNodeId, setDebugHaltedNodeId] = useState<string | null>(null);
  const [debugBpNodeIds, setDebugBpNodeIds] = useState<string[]>([]);
  const [lastProbe, setLastProbe] = useState<DebugProbeResponse | null>(null);
  const [probeLoading, setProbeLoading] = useState(false);
  const [debugFocusSignal, setDebugFocusSignal] = useState<{
    view: 'doctor' | 'probe' | 'blocks' | 'ila';
    seq: number;
  } | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resizeStartRef = useRef({ startX: 0, startWidth: 540 });
  const graphSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const historyRef = useRef<{ past: EditorSnapshot[]; future: EditorSnapshot[] }>({
    past: [],
    future: [],
  });
  const lastCoalesceAtRef = useRef<number>(0);
  const latestStateRef = useRef<EditorSnapshot>({ nodes: [], edges: [], pins: [] });
  const syncQueueRef = useRef<Promise<void>>(Promise.resolve());
  const applySeqRef = useRef(0);
  const inFlightSavesRef = useRef(0);
  const actionLockRef = useRef(false);

  useEffect(() => {
    latestStateRef.current = { nodes, edges, pins };
  }, [nodes, edges, pins]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (graphSaveTimerRef.current !== null || inFlightSavesRef.current > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  useEffect(() => {
    if (!isResizingRight) return;
    const onMove = (e: MouseEvent) => {
      const delta = resizeStartRef.current.startX - e.clientX;
      const maxW = Math.max(520, window.innerWidth - 340);
      const next = Math.min(maxW, Math.max(360, resizeStartRef.current.startWidth + delta));
      setRightWidth(next);
    };
    const onUp = () => setIsResizingRight(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isResizingRight]);

  // Sync initial tab from URL query param (?tab=pins|serial|telemetry|settings)
  useEffect(() => {
    const tab = searchParams.get('tab');
    if (tab === 'pins') {
      setViewMode('graph');
      setRightTab('pinout');
      setActiveRail('pins');
    } else if (tab === 'serial') {
      setTerminalTab('serial');
      setTerminalCollapsed(false);
      setActiveRail('serial');
    } else if (tab === 'telemetry') {
      setTerminalTab('telemetry');
      setTerminalCollapsed(false);
      setActiveRail('telemetry');
    } else if (tab === 'settings') {
      setSettingsModalOpen(true);
    }
  }, [searchParams]);

  const streamBuildLogs = useCallback(
    (
      buildId: number,
      stage: 'vivado' | 'vitis' | 'jtag_pl' | 'jtag_all',
      keepExistingUntilStream = false
    ) => {
      eventSourceRef.current?.close();
      actionLockRef.current = true;
      setIsBuildRunning(true);
      setActiveBuildStage(stage);
      if (!keepExistingUntilStream) {
        setBuildLogs([]);
      }
      setTerminalTab('build');
      setTerminalCollapsed(false);

      const es = new EventSource(`/api/builds/${buildId}/stream`);
      eventSourceRef.current = es;
      let clearedOptimistic = !keepExistingUntilStream;

      es.onmessage = (evt) => {
        try {
          const payload = JSON.parse(evt.data);
          if (payload.line) {
            if (!clearedOptimistic) {
              clearedOptimistic = true;
              setBuildLogs([payload.line]);
            } else {
              setBuildLogs((prev) => [...prev, payload.line]);
            }
          }
          if (payload.done) {
            es.close();
            actionLockRef.current = false;
            setIsBuildRunning(false);
            setActiveBuildStage(null);
            void api.getProject(projectId).then((d) => {
              setProject(d.project);
              setBuilds(d.builds);
              setCodegen(d.codegen);
              if (d.cacheStatus) setCacheStatus(d.cacheStatus);
            });
          }
        } catch {
          // ignore malformed SSE chunk
        }
      };

      es.onerror = () => {
        es.close();
        actionLockRef.current = false;
        setIsBuildRunning(false);
        setActiveBuildStage(null);
      };
    },
    [projectId]
  );

  const syncHistoryCounts = useCallback(() => {
    setHistoryCounts({
      undo: historyRef.current.past.length,
      redo: historyRef.current.future.length,
    });
  }, []);

  const resetHistory = useCallback(() => {
    historyRef.current = { past: [], future: [] };
    lastCoalesceAtRef.current = 0;
    syncHistoryCounts();
  }, [syncHistoryCounts]);

  const pushHistory = useCallback(
    (coalesce = false) => {
      const now = Date.now();
      if (coalesce && now - lastCoalesceAtRef.current < COALESCE_WINDOW_MS) {
        return;
      }
      lastCoalesceAtRef.current = coalesce ? now : 0;
      const cur = latestStateRef.current;
      const snap = cloneSnapshot(cur.nodes, cur.edges, cur.pins);
      const past = historyRef.current.past;
      past.push(snap);
      if (past.length > MAX_UNDO_HISTORY) {
        past.splice(0, past.length - MAX_UNDO_HISTORY);
      }
      historyRef.current.future = [];
      syncHistoryCounts();
    },
    [syncHistoryCounts]
  );

  const reportOutputError = useCallback((context: string, err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[StudioEditor] ${context}:`, err);
    setOutputNotes((prev) => [
      ...prev,
      `[${new Date().toLocaleTimeString()}] [ERROR] ${context}: ${msg}`,
    ]);
    setTerminalTab('output');
    setTerminalCollapsed(false);
  }, []);

  const pushSnapshotDirect = useCallback(
    (snap: EditorSnapshot) => {
      const past = historyRef.current.past;
      past.push(snap);
      if (past.length > MAX_UNDO_HISTORY) {
        past.splice(0, past.length - MAX_UNDO_HISTORY);
      }
      historyRef.current.future = [];
      lastCoalesceAtRef.current = 0;
      syncHistoryCounts();
    },
    [syncHistoryCounts]
  );

  const enqueueSync = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    inFlightSavesRef.current += 1;
    const run = syncQueueRef.current.then(task, task);
    syncQueueRef.current = run.then(
      () => {
        inFlightSavesRef.current = Math.max(0, inFlightSavesRef.current - 1);
      },
      () => {
        inFlightSavesRef.current = Math.max(0, inFlightSavesRef.current - 1);
      }
    );
    return run;
  }, []);

  const refreshVersions = useCallback(async () => {
    if (!projectId) return;
    setVersionsLoading(true);
    try {
      const list = await api.listVersions(projectId);
      setVersions(list);
      setVersionsError(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setVersionsError(msg);
      console.error('[StudioEditor] Failed to refresh versions:', err);
    } finally {
      setVersionsLoading(false);
    }
  }, [projectId]);

  const loadWorkspace = useCallback(async () => {
    if (!projectId) return;
    if (graphSaveTimerRef.current) {
      clearTimeout(graphSaveTimerRef.current);
      graphSaveTimerRef.current = null;
    }
    setLoading(true);
    setVersionsLoading(true);
    setVersionsError(null);
    try {
      const [detail, list, versionResult] = await Promise.all([
        api.getProject(projectId),
        api.listProjects(),
        api
          .listVersions(projectId)
          .then((items) => ({ items, error: null as string | null }))
          .catch((err: unknown) => ({
            items: [] as ProjectVersionRecord[],
            error: err instanceof Error ? err.message : String(err),
          })),
      ]);
      setProject(detail.project);
      try {
        window.localStorage.setItem('zynq_last_project_id', String(detail.project.id));
      } catch {
        // ignore storage errors
      }
      setNodes(detail.nodes);
      setEdges(detail.edges);
      setPins(detail.pins);
      latestStateRef.current = cloneSnapshot(detail.nodes, detail.edges, detail.pins);
      setBuilds(detail.builds);
      setCodegen(detail.codegen);
      setCacheStatus(detail.cacheStatus ?? null);
      setAllProjects(list);
      setVersions(versionResult.items);
      setVersionsError(versionResult.error);
      resetHistory();

      const defaultSel =
        detail.nodes.find((n) => n.type === 'dma_controller') || detail.nodes[0] || null;
      setSelectedNodeId(defaultSel?.id ?? null);

      if (detail.builds[0]?.logsText) {
        setBuildLogs(detail.builds[0].logsText.split('\n'));
      } else {
        setBuildLogs([]);
      }
      const runningBuild = detail.builds.find((b) => b.status === 'running');
      if (runningBuild) {
        const inferredStage: 'vivado' | 'vitis' | 'jtag_pl' | 'jtag_all' =
          runningBuild.stage === 'vivado_bitstream'
            ? 'vivado'
            : runningBuild.stage === 'vitis_elf'
            ? 'vitis'
            : 'jtag_all';
        streamBuildLogs(runningBuild.id, inferredStage);
      } else {
        actionLockRef.current = false;
        setIsBuildRunning(false);
        setActiveBuildStage(null);
      }
      setOutputNotes([
        `[${new Date().toLocaleTimeString()}] Loaded ${detail.project.name} (${detail.nodes.length} blocks, ${detail.edges.length} nets, ${detail.pins.length} EBAZ4205 pins).`,
      ]);
    } finally {
      setLoading(false);
      setVersionsLoading(false);
    }
  }, [projectId, resetHistory, streamBuildLogs]);

  useEffect(() => {
    void loadWorkspace();
    return () => {
      eventSourceRef.current?.close();
    };
  }, [loadWorkspace]);

  useEffect(() => {
    return () => {
      if (graphSaveTimerRef.current) clearTimeout(graphSaveTimerRef.current);
    };
  }, []);

  const persistGraph = useCallback(
    (nextNodes: SchematicNode[], nextEdges: SchematicEdge[]) => {
      if (!projectId) return Promise.resolve();
      if (graphSaveTimerRef.current) {
        clearTimeout(graphSaveTimerRef.current);
        graphSaveTimerRef.current = null;
      }
      const seq = ++applySeqRef.current;
      return enqueueSync(async () => {
        const res = await api.saveGraph(projectId, nextNodes, nextEdges);
        if (seq === applySeqRef.current) {
          setCodegen(res.codegen);
          if (res.cacheStatus) setCacheStatus(res.cacheStatus);
        }
      });
    },
    [enqueueSync, projectId]
  );

  const schedulePersistGraph = useCallback(
    (nextNodes: SchematicNode[], nextEdges: SchematicEdge[]) => {
      if (!projectId) return;
      if (graphSaveTimerRef.current) clearTimeout(graphSaveTimerRef.current);
      graphSaveTimerRef.current = setTimeout(() => {
        graphSaveTimerRef.current = null;
        void persistGraph(nextNodes, nextEdges).catch((err) => {
          reportOutputError('Auto-save schematic', err);
        });
      }, 280);
    },
    [persistGraph, projectId, reportOutputError]
  );

  const handleSavePins = useCallback(
    async (nextPins: PinMapping[], recordUndo = true) => {
      if (recordUndo) {
        pushHistory(false);
      }
      const seq = ++applySeqRef.current;
      await enqueueSync(async () => {
        const res = await api.savePins(projectId, nextPins);
        latestStateRef.current = cloneSnapshot(
          latestStateRef.current.nodes,
          latestStateRef.current.edges,
          res.pins
        );
        setPins(res.pins);
        if (seq === applySeqRef.current) {
          setCodegen(res.codegen);
          if (res.cacheStatus) setCacheStatus(res.cacheStatus);
        }
        setOutputNotes((prev) => [
          ...prev,
          `[${new Date().toLocaleTimeString()}] Updated EBAZ4205 XDC constraints (${res.pins.length} active pins).`,
        ]);
      });
    },
    [enqueueSync, projectId, pushHistory]
  );

  const applySnapshot = useCallback(
    async (snap: EditorSnapshot, label: string) => {
      if (graphSaveTimerRef.current) {
        clearTimeout(graphSaveTimerRef.current);
        graphSaveTimerRef.current = null;
      }
      lastCoalesceAtRef.current = 0;

      const curPinsKey = JSON.stringify(latestStateRef.current.pins);
      const nextPinsKey = JSON.stringify(snap.pins);
      const pinsChanged = curPinsKey !== nextPinsKey;

      latestStateRef.current = cloneSnapshot(snap.nodes, snap.edges, snap.pins);
      setNodes(snap.nodes);
      setEdges(snap.edges);
      if (pinsChanged) {
        setPins(snap.pins);
      }

      setSelectedNodeId((prev) =>
        prev && snap.nodes.some((n) => n.id === prev) ? prev : null
      );
      setSelectedEdgeId((prev) =>
        prev && snap.edges.some((ed) => ed.id === prev) ? prev : null
      );

      const seq = ++applySeqRef.current;
      try {
        await enqueueSync(async () => {
          const graphRes = await api.saveGraph(projectId, snap.nodes, snap.edges);
          if (pinsChanged) {
            const pinRes = await api.savePins(projectId, snap.pins);
            if (seq === applySeqRef.current) {
              latestStateRef.current = cloneSnapshot(snap.nodes, snap.edges, pinRes.pins);
              setPins(pinRes.pins);
              setCodegen(pinRes.codegen);
              if (pinRes.cacheStatus) setCacheStatus(pinRes.cacheStatus);
            }
          } else if (seq === applySeqRef.current) {
            setCodegen(graphRes.codegen);
            if (graphRes.cacheStatus) setCacheStatus(graphRes.cacheStatus);
          }
        });
        setOutputNotes((prev) => [
          ...prev,
          `[${new Date().toLocaleTimeString()}] ${label} (${snap.nodes.length} blocks, ${snap.edges.length} nets, ${snap.pins.length} pins).`,
        ]);
      } catch (err) {
        reportOutputError(`${label} sync failed`, err);
      }
    },
    [enqueueSync, projectId, reportOutputError]
  );

  const handleUndo = useCallback(() => {
    const past = historyRef.current.past;
    if (past.length === 0) return;
    const target = past.pop()!;
    const cur = latestStateRef.current;
    historyRef.current.future.push(cloneSnapshot(cur.nodes, cur.edges, cur.pins));
    syncHistoryCounts();
    void applySnapshot(target, 'Undo');
  }, [applySnapshot, syncHistoryCounts]);

  const handleRedo = useCallback(() => {
    const future = historyRef.current.future;
    if (future.length === 0) return;
    const target = future.pop()!;
    const cur = latestStateRef.current;
    historyRef.current.past.push(cloneSnapshot(cur.nodes, cur.edges, cur.pins));
    syncHistoryCounts();
    void applySnapshot(target, 'Redo');
  }, [applySnapshot, syncHistoryCounts]);

  const openSaveVersionPanel = useCallback(() => {
    setSettingsModalOpen(false);
    setVersionsModalOpen(true);
    setFocusSaveVersionSeq((n) => n + 1);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (settingsModalOpen) {
          setSettingsModalOpen(false);
          return;
        }
        if (versionsModalOpen) {
          setVersionsModalOpen(false);
          return;
        }
      }

      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;

      const key = e.key.toLowerCase();
      if (key === 's') {
        e.preventDefault();
        openSaveVersionPanel();
        return;
      }

      const active = document.activeElement as HTMLElement | null;
      const tag = active?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        active?.isContentEditable
      ) {
        return;
      }

      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRedo, handleUndo, openSaveVersionPanel, settingsModalOpen, versionsModalOpen]);

  const handleNodesChange = useCallback(
    (
      nextNodes: SchematicNode[],
      shouldPersist: boolean,
      prevNodesSnapshot?: SchematicNode[]
    ) => {
      const cur = latestStateRef.current;
      if (shouldPersist) {
        const baseNodes = prevNodesSnapshot ?? cur.nodes;
        pushSnapshotDirect(cloneSnapshot(baseNodes, cur.edges, cur.pins));
      }
      latestStateRef.current = { ...cur, nodes: nextNodes };
      setNodes(nextNodes);
      if (shouldPersist) {
        const nodeIds = new Set(nextNodes.map((n) => n.id));
        const validEdges = cur.edges.filter(
          (ed) => nodeIds.has(ed.source) && nodeIds.has(ed.target)
        );
        if (validEdges.length !== cur.edges.length) {
          setEdges(validEdges);
        }
        const remainingPins = cur.pins.filter(
          (p) => p.nodeId === 'board_io' || nodeIds.has(p.nodeId)
        );
        const pinsRemoved = remainingPins.length !== cur.pins.length;
        if (pinsRemoved) {
          setPins(remainingPins);
        }
        latestStateRef.current = {
          nodes: nextNodes,
          edges: validEdges,
          pins: remainingPins,
        };
        void persistGraph(nextNodes, validEdges)
          .then(() => {
            if (pinsRemoved) {
              return handleSavePins(remainingPins, false);
            }
            return undefined;
          })
          .catch((err) => {
            reportOutputError('Save schematic layout', err);
          });
      }
    },
    [handleSavePins, persistGraph, pushSnapshotDirect, reportOutputError]
  );

  const handleEdgesChange = useCallback(
    (nextEdges: SchematicEdge[]) => {
      const cur = latestStateRef.current;
      pushHistory(false);
      latestStateRef.current = { ...cur, edges: nextEdges };
      setEdges(nextEdges);
      void persistGraph(cur.nodes, nextEdges).catch((err) => {
        reportOutputError('Save wire connections', err);
      });
    },
    [persistGraph, pushHistory, reportOutputError]
  );

  const handleAddBlock = useCallback(
    (item: BlockLibraryItem, x?: number, y?: number) => {
      const cur = latestStateRef.current;
      pushHistory(false);
      const posX = Math.max(0, Math.round((x ?? 192 + (cur.nodes.length % 4) * 48) / 16) * 16);
      const posY = Math.max(0, Math.round((y ?? 128 + (cur.nodes.length % 3) * 48) / 16) * 16);
      const newNode = createNodeFromLibrary(item, cur.nodes, posX, posY);
      const nextNodes = [...cur.nodes, newNode];
      const newNodePins = buildDefaultPinsForNode(newNode, cur.pins, projectId, nextNodes);
      const nextPins = newNodePins.length > 0 ? [...cur.pins, ...newNodePins] : cur.pins;
      latestStateRef.current = { nodes: nextNodes, edges: cur.edges, pins: nextPins };
      setNodes(nextNodes);
      if (newNodePins.length > 0) {
        setPins(nextPins);
      }
      setSelectedNodeId(newNode.id);
      void persistGraph(nextNodes, cur.edges)
        .then(() => {
          if (newNodePins.length > 0) {
            return handleSavePins(nextPins, false);
          }
          return undefined;
        })
        .catch((err) => {
          reportOutputError(`Add block "${newNode.label}"`, err);
        });
      setOutputNotes((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] Added ${newNode.label} (${newNode.instanceName})${
          newNodePins.length > 0 ? ` with ${newNodePins.length} EBAZ4205 pin(s)` : ''
        } to schematic.`,
      ]);
    },
    [handleSavePins, persistGraph, projectId, pushHistory, reportOutputError]
  );

  const handleUpdateSelectedNode = useCallback(
    (updated: SchematicNode) => {
      const cur = latestStateRef.current;
      pushHistory(true);
      const nextNodes = cur.nodes.map((n) => (n.id === updated.id ? updated : n));
      const validPinIds = new Set(updated.pins.map((p) => p.id));
      const nextEdges = cur.edges.filter((e) => {
        if (e.source === updated.id && !validPinIds.has(e.sourceHandle)) return false;
        if (e.target === updated.id && !validPinIds.has(e.targetHandle)) return false;
        return true;
      });
      latestStateRef.current = { ...cur, nodes: nextNodes, edges: nextEdges };
      setNodes(nextNodes);
      if (nextEdges.length !== cur.edges.length) {
        setEdges(nextEdges);
      }
      schedulePersistGraph(nextNodes, nextEdges);
    },
    [pushHistory, schedulePersistGraph]
  );

  const handleSaveNodePins = useCallback(
    async (nodeId: string, nextNodePins: PinMapping[]) => {
      const curPins = latestStateRef.current.pins;
      const claimedPhys = new Set(
        nextNodePins
          .filter((p) => !/^MIO/i.test(p.ebazPin))
          .map((p) => p.ebazPin.toUpperCase())
      );
      const otherPins = curPins.filter(
        (p) =>
          p.nodeId !== nodeId &&
          (/^MIO/i.test(p.ebazPin) || !claimedPhys.has(p.ebazPin.toUpperCase()))
      );
      await handleSavePins([...otherPins, ...nextNodePins]);
    },
    [handleSavePins]
  );

  const handleSaveVersion = useCallback(
    async (label: string, note: string) => {
      if (graphSaveTimerRef.current) {
        clearTimeout(graphSaveTimerRef.current);
        graphSaveTimerRef.current = null;
        const cur = latestStateRef.current;
        await enqueueSync(async () => {
          const res = await api.saveGraph(projectId, cur.nodes, cur.edges);
          setCodegen(res.codegen);
          if (res.cacheStatus) setCacheStatus(res.cacheStatus);
        });
      }
      const created = await enqueueSync(() => api.createVersion(projectId, label, note));
      setVersions((prev) => [created, ...prev]);
      setVersionsError(null);
      setOutputNotes((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] Saved version #${created.id}: "${created.label}" (${created.blockCount} blocks, ${created.netCount} nets, ${created.pinCount} pins).`,
      ]);
    },
    [enqueueSync, projectId]
  );

  const handleRestoreVersion = useCallback(
    async (version: ProjectVersionRecord) => {
      if (graphSaveTimerRef.current) {
        clearTimeout(graphSaveTimerRef.current);
        graphSaveTimerRef.current = null;
      }
      const prevSnap = cloneSnapshot(
        latestStateRef.current.nodes,
        latestStateRef.current.edges,
        latestStateRef.current.pins
      );
      const seq = ++applySeqRef.current;
      const res = await enqueueSync(() => api.restoreVersion(projectId, version.id, true));
      pushSnapshotDirect(prevSnap);
      setProject(res.project);
      setNodes(res.nodes);
      setEdges(res.edges);
      setPins(res.pins);
      if (seq === applySeqRef.current) {
        setCodegen(res.codegen);
        if (res.cacheStatus) setCacheStatus(res.cacheStatus);
      }
      latestStateRef.current = cloneSnapshot(res.nodes, res.edges, res.pins);
      setSelectedNodeId((prev) =>
        prev && res.nodes.some((n) => n.id === prev) ? prev : res.nodes[0]?.id ?? null
      );
      setSelectedEdgeId((prev) =>
        prev && res.edges.some((ed) => ed.id === prev) ? prev : null
      );
      await refreshVersions();
      setOutputNotes((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] Restored version #${version.id}: "${version.label}"${
          res.backupVersion ? ` (previous state backed up as #${res.backupVersion.id})` : ''
        }.`,
      ]);
    },
    [enqueueSync, projectId, pushSnapshotDirect, refreshVersions]
  );

  const handleDeleteVersion = useCallback(
    async (version: ProjectVersionRecord) => {
      await api.deleteVersion(projectId, version.id);
      setVersions((prev) => prev.filter((v) => v.id !== version.id));
    },
    [projectId]
  );

  const reportActionError = useCallback((label: string, err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    setBuildLogs((prev) => [...prev, `[ERROR] ${label}: ${msg}`]);
    setTerminalTab('build');
    setTerminalCollapsed(false);
  }, []);

  const flushPendingGraphSave = useCallback(async () => {
    if (graphSaveTimerRef.current) {
      clearTimeout(graphSaveTimerRef.current);
      graphSaveTimerRef.current = null;
      const cur = latestStateRef.current;
      await enqueueSync(async () => {
        const res = await api.saveGraph(projectId, cur.nodes, cur.edges);
        setCodegen(res.codegen);
        if (res.cacheStatus) setCacheStatus(res.cacheStatus);
      });
    } else if (inFlightSavesRef.current > 0) {
      await syncQueueRef.current;
    }
  }, [enqueueSync, projectId]);

  const beginImmediateJobFeedback = useCallback(
    (stage: 'vivado' | 'vitis' | 'jtag_pl' | 'jtag_all', message: string) => {
      actionLockRef.current = true;
      setIsBuildRunning(true);
      setActiveBuildStage(stage);
      setTerminalTab('build');
      setTerminalCollapsed(false);
      setBuildLogs([`[INFO] ${message}`]);
    },
    []
  );

  const resetJobLock = useCallback(() => {
    actionLockRef.current = false;
    setIsBuildRunning(false);
    setActiveBuildStage(null);
  }, []);

  const waitForNextPaint = () =>
    new Promise<void>((resolve) => {
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => resolve());
      } else {
        resolve();
      }
    });

  const handleRunVivado = async (forceRebuild = false) => {
    if (actionLockRef.current || isBuildRunning) return;
    beginImmediateJobFeedback(
      'vivado',
      forceRebuild
        ? 'Starting forced FULL Vivado rebuild (bypassing cache) — saving latest schematic edits...'
        : 'Starting Vivado Bitstream build — saving latest schematic edits & queueing job...'
    );
    await waitForNextPaint();
    try {
      await flushPendingGraphSave();
      const res = await api.triggerVivadoBuild(projectId, { forceRebuild });
      setBuildLogs((prev) => [
        ...prev,
        `[INFO] Build #${res.buildId}${forceRebuild ? ' (FULL rebuild)' : ''} accepted by backend — connecting to live log stream...`,
      ]);
      streamBuildLogs(res.buildId, 'vivado', true);
      void refreshVersions();
    } catch (err) {
      resetJobLock();
      reportActionError(forceRebuild ? 'Rebuild Bitstream (Full)' : 'Vivado Bitstream', err);
    }
  };

  const handleRunVitis = async () => {
    if (actionLockRef.current || isBuildRunning) return;
    beginImmediateJobFeedback(
      'vitis',
      'Starting SDK (C/C++ FreeRTOS) build — saving latest schematic edits & queueing job...'
    );
    await waitForNextPaint();
    try {
      await flushPendingGraphSave();
      const res = await api.triggerVitisBuild(projectId);
      setBuildLogs((prev) => [
        ...prev,
        `[INFO] Build #${res.buildId} accepted by backend — connecting to live log stream...`,
      ]);
      streamBuildLogs(res.buildId, 'vitis', true);
      void refreshVersions();
    } catch (err) {
      resetJobLock();
      reportActionError('Build (C/C++ SDK)', err);
    }
  };

  const handleFlash = async (
    transport: 'jtag_pl' | 'jtag_all' | 'jtag' | 'ssh' | 'uart' | 'both' = 'jtag_all'
  ) => {
    if (actionLockRef.current || isBuildRunning) return;
    const stage: 'jtag_pl' | 'jtag_all' = transport === 'jtag_pl' ? 'jtag_pl' : 'jtag_all';
    const label = transport === 'jtag_pl' ? 'Program PL (JTAG)' : 'Deploy & Run (JTAG)';
    beginImmediateJobFeedback(stage, `Starting ${label} — queueing target flash job...`);
    await waitForNextPaint();
    try {
      const res = await api.triggerFlash(projectId, transport);
      setBuildLogs((prev) => [
        ...prev,
        `[INFO] Flash job #${res.buildId} accepted by backend — connecting to live log stream...`,
      ]);
      streamBuildLogs(res.buildId, stage, true);
    } catch (err) {
      resetJobLock();
      reportActionError(label, err);
    }
  };

  const handleUploadBitOrHwh = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const isBit = file.name.toLowerCase().endsWith('.bit');
    if (isBit && file.size > 7 * 1024 * 1024) {
      setOutputNotes((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] [ERROR] ${file.name} exceeds 7 MB upload limit (${(file.size / 1024 / 1024).toFixed(2)} MB).`,
      ]);
      e.target.value = '';
      return;
    }

    let textContent = '';
    let base64Content = '';

    if (isBit) {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const chunks: string[] = [];
      const CHUNK = 0x8000;
      for (let i = 0; i < bytes.length; i += CHUNK) {
        chunks.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
      }
      base64Content = btoa(chunks.join(''));
    } else {
      textContent = (await file.text().catch(() => '')).slice(0, 1_500_000);
    }

    try {
      await flushPendingGraphSave();
      const prevSnap = cloneSnapshot(
        latestStateRef.current.nodes,
        latestStateRef.current.edges,
        latestStateRef.current.pins
      );
      const seq = ++applySeqRef.current;
      const res = await enqueueSync(() =>
        api.importHwh(projectId, file.name, textContent, base64Content)
      );
      pushSnapshotDirect(prevSnap);
      setNodes(res.nodes);
      latestStateRef.current = cloneSnapshot(
        res.nodes,
        latestStateRef.current.edges,
        latestStateRef.current.pins
      );
      if (seq === applySeqRef.current) {
        setCodegen(res.codegen);
        if (res.cacheStatus) setCacheStatus(res.cacheStatus);
      }
      if (res.project) setProject(res.project);
      setSelectedNodeId(res.importedNode.id);
      setOutputNotes((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] Imported ${file.name}${res.savedArtifactPath ? ` -> saved to ${res.savedArtifactPath}` : ''} (${res.detectedModules.length || 1} module(s): ${res.detectedModules.slice(0, 3).join(', ')}) -> added ${res.importedNode.label}.`,
      ]);
    } catch (err) {
      reportOutputError(`Import ${file.name} failed`, err);
    }
    e.target.value = '';
  };

  const handleSwitchViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    if (mode === 'graph') {
      setRightTab('pinout');
    } else if (mode === 'split') {
      setRightTab('code');
    }
  };

  const handleSelectRail = (section: RailSection) => {
    if (section === 'settings') {
      setVersionsModalOpen(false);
      setSettingsModalOpen(true);
      return;
    }
    setActiveRail(section);
    if (section === 'projects') {
      navigate('/projects');
      return;
    }
    if (section === 'pins') {
      setViewMode('graph');
      setRightTab('pinout');
      return;
    }
    if (section === 'serial') {
      setTerminalTab('serial');
      setTerminalCollapsed(false);
      return;
    }
    if (section === 'telemetry') {
      setTerminalTab('telemetry');
      setTerminalCollapsed(false);
      return;
    }
    if (section === 'graph') {
      if (viewMode === 'code') setViewMode('split');
    }
  };

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId]
  );

  const selectedBlockBundle = useMemo(
    () => codegen?.blockBundles?.find((b) => b.nodeId === selectedNodeId) ?? null,
    [codegen, selectedNodeId]
  );

  const handleInspectBlock = useCallback(
    (nodeId: string, focus: 'config' | 'hw' | 'driver') => {
      setSelectedNodeId(nodeId);
      setSelectedEdgeId(null);
      setRequestedInspectorTab((prev) => ({ tab: focus, seq: (prev?.seq ?? 0) + 1 }));
      if (viewMode === 'graph' && rightTab === 'pinout') {
        setPropsCollapsed(false);
      } else {
        setRightTab('properties');
      }
    },
    [rightTab, viewMode]
  );

  const handleOpenCodeFile = useCallback(
    (tab: CodeFileTab) => {
      setRequestedCodeTab((prev) => ({ tab, seq: (prev?.seq ?? 0) + 1 }));
      setRightTab('code');
    },
    []
  );

  if (loading || !project || !codegen) {
    return (
      <div className="h-screen flex items-center justify-center bg-[#F8F9FB]">
        <Spinner label="Opening ZYNQ Programmable Studio workspace..." />
      </div>
    );
  }

  const hasBitstream =
    project.status === 'bitstream_ready' ||
    project.status === 'deployed' ||
    builds.some((b) => b.stage === 'vivado_bitstream' && b.status === 'success');

  const hasSdkElf =
    builds.some((b) => b.stage === 'vitis_elf' && b.status === 'success') ||
    builds.some(
      (b) =>
        b.stage === 'flash_target' &&
        b.status === 'success' &&
        (b.artifactPath || '').includes('ebaz_freertos.elf')
    );

  return (
    <StudioShell
      allProjects={allProjects}
      activeProject={project}
      nodes={nodes}
      activeRail={settingsModalOpen ? 'settings' : activeRail}
      onSelectRail={handleSelectRail}
      viewMode={viewMode}
      onChangeViewMode={handleSwitchViewMode}
      projectMenuOpen={projectMenuOpen}
      onToggleProjectMenu={() => setProjectMenuOpen((v) => !v)}
      onCloseProjectMenu={() => setProjectMenuOpen(false)}
      onSelectProject={(pid) => navigate(`/projects/${pid}`)}
      onUploadBitHwh={() => fileInputRef.current?.click()}
      onForceRebuildVivado={() => void handleRunVivado(true)}
      onBuildSdk={() => void handleRunVitis()}
      onFlashTarget={() => void handleFlash('jtag_pl')}
      onDeployRun={() => void handleFlash('jtag_all')}
      isBuildRunning={isBuildRunning}
      hasBitstream={hasBitstream}
      hasSdkElf={hasSdkElf}
      activeBuildStage={activeBuildStage}
      deviceConnected={serialConnected}
      rightActionsExtra={
        <button
          type="button"
          onClick={() => {
            setSettingsModalOpen(false);
            setVersionsModalOpen((open) => !open);
          }}
          title="Version History & Snapshots (Ctrl+S)"
          className="inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded text-[12px] font-medium transition-colors whitespace-nowrap"
          style={{
            backgroundColor: versionsModalOpen ? '#FFFFFF' : 'rgba(255, 252, 232, 0.72)',
            color: '#1F1B06',
            border: `1px solid ${versionsModalOpen ? '#1F1B06' : '#9E8D03'}`,
            fontWeight: versionsModalOpen ? 600 : 500,
          }}
        >
          <Branch16Regular className="w-4 h-4 shrink-0" />
          <span>Versions{versions.length > 0 ? ` (${versions.length})` : ''}</span>
        </button>
      }
      sidebarDrawer={
        <BlockLibraryDrawer
          onAddBlock={(item) => handleAddBlock(item)}
          collapsed={libraryCollapsed}
          onToggleCollapse={() => setLibraryCollapsed((c) => !c)}
        />
      }
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".bit,.hwh,.xml"
        className="hidden"
        onChange={(e) => void handleUploadBitOrHwh(e)}
      />

      {/* Center + Right Split */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {viewMode === 'code' ? (
          <>
            <div className="flex-1 min-h-0">
              <CodePanel
                projectName={project.name}
                codegen={codegen}
                builds={builds}
                fullWidth
              />
            </div>
            <TerminalPanel
              activeTab={terminalTab}
              onChangeTab={setTerminalTab}
              logs={buildLogs}
              outputNotes={outputNotes}
              isRunning={isBuildRunning}
              builds={builds}
              activeBuildStage={activeBuildStage}
              cacheStatus={cacheStatus}
              nodes={nodes}
              project={project}
              collapsed={terminalCollapsed}
              onToggleCollapse={() => setTerminalCollapsed((c) => !c)}
              onSerialConnectionChange={(connected) => setSerialConnected(connected)}
              lastProbe={lastProbe}
              probeLoading={probeLoading}
              debugFocusSignal={debugFocusSignal}
              onRequestProbe={(opts) => {
                setProbeLoading(true);
                setTerminalTab('debug');
                setTerminalCollapsed(false);
                setDebugFocusSignal({ view: 'probe', seq: Date.now() });
                api
                  .debugProbe(project.id, opts)
                  .then((res) => setLastProbe(res))
                  .catch((err) =>
                    setOutputNotes((prev) => [
                      ...prev,
                      `[${new Date().toLocaleTimeString()}] [PROBE ERR] ${(err as Error).message}`,
                    ])
                  )
                  .finally(() => setProbeLoading(false));
              }}
              onDiagnoseUpdate={(bh, haltedId) => {
                setDebugBlockHealth(bh);
                setDebugHaltedNodeId(haltedId);
              }}
              onBreakpointsChange={(ids) => setDebugBpNodeIds(ids)}
              onOpenCodeForNode={(nid) => {
                setSelectedNodeId(nid);
                handleInspectBlock(nid, 'driver');
              }}
            />
          </>
        ) : (
          <div className="flex-1 flex min-h-0 overflow-hidden">
            {/* Center Column: Schematic Canvas + Bottom Dockable Terminal */}
            <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
              <div className="flex-1 flex flex-col min-w-0 min-h-0">
                <SchematicCanvas
                  projectId={project.id}
                  nodes={nodes}
                  edges={edges}
                  blockBundles={codegen.blockBundles}
                  selectedNodeId={selectedNodeId}
                  selectedEdgeId={selectedEdgeId}
                  onSelectNode={(nid) => setSelectedNodeId(nid)}
                  onSelectEdge={(eid) => setSelectedEdgeId(eid)}
                  onInspectBlock={handleInspectBlock}
                  onNodesChange={handleNodesChange}
                  onEdgesChange={handleEdgesChange}
                  onDropLibraryBlock={(item, x, y) => handleAddBlock(item, x, y)}
                  onRunVivadoTcl={() => void handleRunVivado()}
                  onUndo={handleUndo}
                  onRedo={handleRedo}
                  canUndo={historyCounts.undo > 0}
                  canRedo={historyCounts.redo > 0}
                  undoCount={historyCounts.undo}
                  redoCount={historyCounts.redo}
                  isRunning={activeBuildStage === 'vivado'}
                  isBusy={isBuildRunning}
                  blockHealthMap={debugBlockHealth}
                  breakpointNodeIds={debugBpNodeIds}
                  haltedNodeId={debugHaltedNodeId}
                  onProbeSignal={(sig) =>
                    setOutputNotes((prev) => [
                      ...prev,
                      `[${new Date().toLocaleTimeString()}] [PROBE] ${sig}`,
                    ])
                  }
                  onProbeNode={(node) => {
                    setProbeLoading(true);
                    setTerminalTab('debug');
                    setTerminalCollapsed(false);
                    setDebugFocusSignal({ view: 'probe', seq: Date.now() });
                    api
                      .debugProbe(project.id, { nodeId: node.id })
                      .then((res) => setLastProbe(res))
                      .catch((err) =>
                        setOutputNotes((prev) => [
                          ...prev,
                          `[${new Date().toLocaleTimeString()}] [PROBE ERR] ${(err as Error).message}`,
                        ])
                      )
                      .finally(() => setProbeLoading(false));
                  }}
                />
              </div>

              <TerminalPanel
                activeTab={terminalTab}
                onChangeTab={setTerminalTab}
                logs={buildLogs}
                outputNotes={outputNotes}
                isRunning={isBuildRunning}
                builds={builds}
                activeBuildStage={activeBuildStage}
                cacheStatus={cacheStatus}
                nodes={nodes}
                project={project}
                collapsed={terminalCollapsed}
                onToggleCollapse={() => setTerminalCollapsed((c) => !c)}
                onSerialConnectionChange={(connected) => setSerialConnected(connected)}
                lastProbe={lastProbe}
                probeLoading={probeLoading}
                debugFocusSignal={debugFocusSignal}
                onRequestProbe={(opts) => {
                  setProbeLoading(true);
                  setTerminalTab('debug');
                  setTerminalCollapsed(false);
                  setDebugFocusSignal({ view: 'probe', seq: Date.now() });
                  api
                    .debugProbe(project.id, opts)
                    .then((res) => setLastProbe(res))
                    .catch((err) =>
                      setOutputNotes((prev) => [
                        ...prev,
                        `[${new Date().toLocaleTimeString()}] [PROBE ERR] ${(err as Error).message}`,
                      ])
                    )
                    .finally(() => setProbeLoading(false));
                }}
                onDiagnoseUpdate={(bh, haltedId) => {
                  setDebugBlockHealth(bh);
                  setDebugHaltedNodeId(haltedId);
                }}
                onBreakpointsChange={(ids) => setDebugBpNodeIds(ids)}
                onOpenCodeForNode={(nid) => {
                  setSelectedNodeId(nid);
                  handleInspectBlock(nid, 'driver');
                }}
              />
            </div>

            {/* Drag Splitter Handle for Expanding Right Side Panel */}
            <div
              role="separator"
              aria-orientation="vertical"
              title="Drag to resize side panel (double-click to toggle wide)"
              onMouseDown={(e) => {
                e.preventDefault();
                resizeStartRef.current = { startX: e.clientX, startWidth: rightWidth };
                setIsResizingRight(true);
              }}
              onDoubleClick={() => setRightWidth((w) => (w > 600 ? 540 : 720))}
              className={`w-1.5 cursor-col-resize flex items-center justify-center border-l border-slate-200 transition-colors shrink-0 ${
                isResizingRight
                  ? 'bg-[#CFB904]/30 border-l-[#CFB904]'
                  : 'bg-[#F8F9FB] hover:bg-[#EAD971]/35 hover:border-l-[#CFB904]'
              }`}
            >
              <div className="w-[2px] h-8 rounded-full bg-slate-300" />
            </div>

            {/* Right Panel */}
            <aside
              style={{ width: rightWidth }}
              className={`bg-white flex flex-col shrink-0 min-h-0 ${
                isResizingRight ? 'select-none' : ''
              }`}
            >
              {/* Right Panel Top Tabs (Code, Board & Pinout, Node Properties only) */}
              <div className="h-9 px-2 border-b border-slate-200 bg-[#F8F9FB] flex items-center justify-between gap-1 shrink-0 overflow-x-auto">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setRightTab('code')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[12px] font-medium whitespace-nowrap ${
                      rightTab === 'code'
                        ? 'bg-white text-slate-900 font-semibold border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Code16Regular />
                    <span>{viewMode === 'graph' ? 'Code' : `Code: ${codegen.cFilename}`}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRightTab('pinout')}
                    className={`px-2.5 py-1 rounded text-[12px] font-medium whitespace-nowrap ${
                      rightTab === 'pinout'
                        ? 'bg-white text-slate-900 font-semibold border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Board &amp; Pinout
                  </button>
                  <button
                    type="button"
                    onClick={() => setRightTab('properties')}
                    className={`px-2.5 py-1 rounded text-[12px] font-medium whitespace-nowrap ${
                      rightTab === 'properties'
                        ? 'bg-white text-slate-900 font-semibold border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Node Properties
                  </button>
                </div>
              </div>

              {/* Right Panel Main Body */}
              <div className="flex-1 overflow-y-auto min-h-0">
                {rightTab === 'pinout' && (
                  <BoardPinoutPanel
                    projectId={project.id}
                    pins={pins}
                    nodes={nodes}
                    onSavePins={handleSavePins}
                  />
                )}

                {rightTab === 'code' && (
                  <CodePanel
                    projectName={project.name}
                    codegen={codegen}
                    builds={builds}
                    requestedTab={requestedCodeTab}
                  />
                )}

                {rightTab === 'properties' && (
                  <PropertiesPanel
                    node={selectedNode}
                    pins={pins}
                    allNodes={nodes}
                    projectId={project.id}
                    bundle={selectedBlockBundle}
                    requestedSubTab={requestedInspectorTab}
                    onUpdateNode={handleUpdateSelectedNode}
                    onSaveNodePins={handleSaveNodePins}
                    onOpenCodeFile={handleOpenCodeFile}
                  />
                )}
              </div>

              {/* Component Properties Dock (visible at bottom of right panel in Node Graph / Pinout mode) */}
              {viewMode === 'graph' && rightTab === 'pinout' && (
                <div className="border-t border-slate-200 bg-white shrink-0">
                  <button
                    type="button"
                    onClick={() => setPropsCollapsed((v) => !v)}
                    className="w-full px-3 py-1.5 bg-[#F8F9FB] border-b border-slate-200 flex items-center justify-between text-[12px] font-semibold text-slate-900"
                  >
                    <span>Component Properties (Config · Verilog · Vitis C)</span>
                    {propsCollapsed ? <ChevronUp16Regular /> : <ChevronDown16Regular />}
                  </button>
                  {!propsCollapsed && (
                    <div className="max-h-[260px] overflow-y-auto">
                      <PropertiesPanel
                        node={selectedNode}
                        pins={pins}
                        allNodes={nodes}
                        projectId={project.id}
                        bundle={selectedBlockBundle}
                        requestedSubTab={requestedInspectorTab}
                        onUpdateNode={handleUpdateSelectedNode}
                        onSaveNodePins={handleSaveNodePins}
                        onOpenCodeFile={handleOpenCodeFile}
                      />
                    </div>
                  )}
                </div>
              )}
            </aside>
          </div>
        )}
      </div>

      {/* Target & Flash Settings Modal Popup */}
      {settingsModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Target & Flash Settings"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSettingsModalOpen(false);
          }}
        >
          <div className="w-[min(860px,92vw)] max-h-[84vh] bg-white border border-slate-200 rounded-lg shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-3 bg-[#F8F9FB] border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-md bg-[#F6EEB8] border border-[#E3D46C] text-[#494107] flex items-center justify-center shrink-0">
                  <Settings20Regular />
                </div>
                <div className="min-w-0">
                  <h2 className="text-[14px] font-semibold text-slate-900 leading-tight">
                    Target &amp; Flash Settings
                  </h2>
                  <p className="text-[11.5px] text-slate-500 leading-tight mt-0.5 truncate">
                    EBAZ4205 (XC7Z010-CLG400) · Xilinx hw_server JTAG, UART Serial, and Local CLI
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSettingsModalOpen(false)}
                aria-label="Close Target & Flash Settings"
                title="Close (Esc)"
                className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition-colors shrink-0"
              >
                <Dismiss16Regular />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto min-h-0">
              <TargetSettingsPanel
                inModal
                project={project}
                builds={builds}
                onSaveProject={async (patch) => {
                  const res = await api.updateProject(project.id, patch);
                  setProject(res.project);
                  setCodegen(res.codegen);
                  if (res.cacheStatus) setCacheStatus(res.cacheStatus);
                }}
                onSelectBuildLogs={(logs) => {
                  setBuildLogs(logs.split('\n'));
                  setTerminalTab('build');
                  setTerminalCollapsed(false);
                  setSettingsModalOpen(false);
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Version History & Snapshots Modal Popup */}
      {versionsModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Version History & Snapshots"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setVersionsModalOpen(false);
          }}
        >
          <div className="w-[min(780px,90vw)] max-h-[82vh] bg-white border border-slate-200 rounded-lg shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-3 bg-[#F8F9FB] border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-md bg-[#F6EEB8] border border-[#E3D46C] text-[#494107] flex items-center justify-center shrink-0">
                  <Branch16Regular className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-[14px] font-semibold text-slate-900 leading-tight">
                    Version History &amp; Snapshots
                  </h2>
                  <p className="text-[11.5px] text-slate-500 leading-tight mt-0.5 truncate">
                    Named checkpoints of your schematic and EBAZ4205 pinout (auto-saved before builds)
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11px] font-medium text-slate-600 bg-white border border-slate-200 rounded px-2 py-0.5 whitespace-nowrap">
                  Current: {nodes.length}B · {edges.length}N · {pins.length}P
                </span>
                <button
                  type="button"
                  onClick={() => setVersionsModalOpen(false)}
                  aria-label="Close Version History"
                  title="Close (Esc)"
                  className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition-colors shrink-0"
                >
                  <Dismiss16Regular />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto min-h-0">
              <VersionHistoryPanel
                inModal
                projectId={project.id}
                versions={versions}
                loading={versionsLoading}
                loadError={versionsError}
                isBuildRunning={isBuildRunning}
                currentBlockCount={nodes.length}
                currentNetCount={edges.length}
                currentPinCount={pins.length}
                focusSaveSeq={focusSaveVersionSeq}
                onRetryLoad={() => void refreshVersions()}
                onSaveVersion={handleSaveVersion}
                onRestoreVersion={handleRestoreVersion}
                onDeleteVersion={handleDeleteVersion}
              />
            </div>
          </div>
        </div>
      )}
    </StudioShell>
  );
}
