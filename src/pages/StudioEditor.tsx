import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Spinner } from '@fluentui/react-components';
import {
  ChevronDown16Regular,
  ChevronUp16Regular,
  Code16Regular,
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
import { createNodeFromLibrary, type BlockLibraryItem } from '../shared/blockTemplates';
import { buildDefaultPinsForNode } from '../shared/ioPinSpecs';
import type {
  BuildRunRecord,
  CodegenBundle,
  PinMapping,
  ProjectRecord,
  SchematicEdge,
  SchematicNode,
} from '../shared/types';

type RightPanelTab = 'pinout' | 'properties' | 'code' | 'settings';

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
  const [codegen, setCodegen] = useState<CodegenBundle | null>(null);
  const [loading, setLoading] = useState(true);

  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [rightTab, setRightTab] = useState<RightPanelTab>('code');
  const [activeRail, setActiveRail] = useState<RailSection>('graph');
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
  const [serialConnected, setSerialConnected] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [rightWidth, setRightWidth] = useState(540);
  const [isResizingRight, setIsResizingRight] = useState(false);

  const eventSourceRef = useRef<EventSource | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resizeStartRef = useRef({ startX: 0, startWidth: 540 });
  const graphSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
      setViewMode('split');
      setRightTab('settings');
      setActiveRail('settings');
    }
  }, [searchParams]);

  const loadWorkspace = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    try {
      const [detail, list] = await Promise.all([
        api.getProject(projectId),
        api.listProjects(),
      ]);
      setProject(detail.project);
      setNodes(detail.nodes);
      setEdges(detail.edges);
      setPins(detail.pins);
      setBuilds(detail.builds);
      setCodegen(detail.codegen);
      setAllProjects(list);

      const defaultSel =
        detail.nodes.find((n) => n.type === 'dma_controller') || detail.nodes[0] || null;
      setSelectedNodeId(defaultSel?.id ?? null);

      if (detail.builds[0]?.logsText) {
        setBuildLogs(detail.builds[0].logsText.split('\n'));
      } else {
        setBuildLogs([]);
      }
      setOutputNotes([
        `[${new Date().toLocaleTimeString()}] Loaded ${detail.project.name} (${detail.nodes.length} blocks, ${detail.edges.length} nets, ${detail.pins.length} EBAZ4205 pins).`,
      ]);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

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
    async (nextNodes: SchematicNode[], nextEdges: SchematicEdge[]) => {
      if (!projectId) return;
      if (graphSaveTimerRef.current) {
        clearTimeout(graphSaveTimerRef.current);
        graphSaveTimerRef.current = null;
      }
      const res = await api.saveGraph(projectId, nextNodes, nextEdges);
      setCodegen(res.codegen);
    },
    [projectId]
  );

  const schedulePersistGraph = useCallback(
    (nextNodes: SchematicNode[], nextEdges: SchematicEdge[]) => {
      if (!projectId) return;
      if (graphSaveTimerRef.current) clearTimeout(graphSaveTimerRef.current);
      graphSaveTimerRef.current = setTimeout(() => {
        graphSaveTimerRef.current = null;
        void api.saveGraph(projectId, nextNodes, nextEdges).then((res) => {
          setCodegen(res.codegen);
        });
      }, 280);
    },
    [projectId]
  );

  const handleSavePins = useCallback(
    async (nextPins: PinMapping[]) => {
      const res = await api.savePins(projectId, nextPins);
      setPins(res.pins);
      setCodegen(res.codegen);
      setOutputNotes((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] Updated EBAZ4205 XDC constraints (${res.pins.length} active pins).`,
      ]);
    },
    [projectId]
  );

  const handleNodesChange = useCallback(
    (nextNodes: SchematicNode[], shouldPersist: boolean) => {
      setNodes(nextNodes);
      if (shouldPersist) {
        const nodeIds = new Set(nextNodes.map((n) => n.id));
        const validEdges = edges.filter(
          (ed) => nodeIds.has(ed.source) && nodeIds.has(ed.target)
        );
        if (validEdges.length !== edges.length) {
          setEdges(validEdges);
        }
        const remainingPins = pins.filter(
          (p) => p.nodeId === 'board_io' || nodeIds.has(p.nodeId)
        );
        const pinsRemoved = remainingPins.length !== pins.length;
        if (pinsRemoved) {
          setPins(remainingPins);
        }
        void persistGraph(nextNodes, validEdges).then(() => {
          if (pinsRemoved) {
            return handleSavePins(remainingPins);
          }
          return undefined;
        });
      }
    },
    [edges, handleSavePins, persistGraph, pins]
  );

  const handleEdgesChange = useCallback(
    (nextEdges: SchematicEdge[]) => {
      setEdges(nextEdges);
      void persistGraph(nodes, nextEdges);
    },
    [nodes, persistGraph]
  );

  const handleAddBlock = useCallback(
    (item: BlockLibraryItem, x?: number, y?: number) => {
      const posX = x ?? 180 + (nodes.length % 4) * 48;
      const posY = y ?? 120 + (nodes.length % 3) * 48;
      const newNode = createNodeFromLibrary(item, nodes, posX, posY);
      const nextNodes = [...nodes, newNode];
      const newNodePins = buildDefaultPinsForNode(newNode, pins, projectId, nextNodes);
      const nextPins = newNodePins.length > 0 ? [...pins, ...newNodePins] : pins;
      setNodes(nextNodes);
      if (newNodePins.length > 0) {
        setPins(nextPins);
      }
      setSelectedNodeId(newNode.id);
      void persistGraph(nextNodes, edges).then(() => {
        if (newNodePins.length > 0) {
          return handleSavePins(nextPins);
        }
        return undefined;
      });
      setOutputNotes((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] Added ${newNode.label} (${newNode.instanceName})${
          newNodePins.length > 0 ? ` with ${newNodePins.length} EBAZ4205 pin(s)` : ''
        } to schematic.`,
      ]);
    },
    [edges, handleSavePins, nodes, persistGraph, pins, projectId]
  );

  const handleUpdateSelectedNode = useCallback(
    (updated: SchematicNode) => {
      const nextNodes = nodes.map((n) => (n.id === updated.id ? updated : n));
      const validPinIds = new Set(updated.pins.map((p) => p.id));
      const nextEdges = edges.filter((e) => {
        if (e.source === updated.id && !validPinIds.has(e.sourceHandle)) return false;
        if (e.target === updated.id && !validPinIds.has(e.targetHandle)) return false;
        return true;
      });
      setNodes(nextNodes);
      if (nextEdges.length !== edges.length) {
        setEdges(nextEdges);
      }
      schedulePersistGraph(nextNodes, nextEdges);
    },
    [edges, nodes, schedulePersistGraph]
  );

  const handleSaveNodePins = useCallback(
    async (nodeId: string, nextNodePins: PinMapping[]) => {
      const claimedPhys = new Set(
        nextNodePins
          .filter((p) => !/^MIO/i.test(p.ebazPin))
          .map((p) => p.ebazPin.toUpperCase())
      );
      const otherPins = pins.filter(
        (p) =>
          p.nodeId !== nodeId &&
          (/^MIO/i.test(p.ebazPin) || !claimedPhys.has(p.ebazPin.toUpperCase()))
      );
      await handleSavePins([...otherPins, ...nextNodePins]);
    },
    [handleSavePins, pins]
  );

  const streamBuildLogs = useCallback(
    (buildId: number) => {
      eventSourceRef.current?.close();
      setIsBuildRunning(true);
      setBuildLogs([]);
      setTerminalTab('build');
      setTerminalCollapsed(false);

      const es = new EventSource(`/api/builds/${buildId}/stream`);
      eventSourceRef.current = es;

      es.onmessage = (evt) => {
        try {
          const payload = JSON.parse(evt.data);
          if (payload.line) {
            setBuildLogs((prev) => [...prev, payload.line]);
          }
          if (payload.done) {
            es.close();
            setIsBuildRunning(false);
            void api.getProject(projectId).then((d) => {
              setProject(d.project);
              setBuilds(d.builds);
              setCodegen(d.codegen);
            });
          }
        } catch {
          // ignore malformed SSE chunk
        }
      };

      es.onerror = () => {
        es.close();
        setIsBuildRunning(false);
      };
    },
    [projectId]
  );

  const handleRunVivado = async () => {
    const res = await api.triggerVivadoBuild(projectId);
    streamBuildLogs(res.buildId);
  };

  const handleRunVitis = async () => {
    const res = await api.triggerVitisBuild(projectId);
    streamBuildLogs(res.buildId);
  };

  const handleFlash = async (
    transport: 'jtag_pl' | 'jtag_all' | 'jtag' | 'ssh' | 'uart' | 'both' = 'jtag_all'
  ) => {
    const res = await api.triggerFlash(projectId, transport);
    streamBuildLogs(res.buildId);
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
      const res = await api.importHwh(projectId, file.name, textContent, base64Content);
      setNodes(res.nodes);
      setCodegen(res.codegen);
      if (res.project) setProject(res.project);
      setSelectedNodeId(res.importedNode.id);
      setOutputNotes((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] Imported ${file.name}${res.savedArtifactPath ? ` -> saved to ${res.savedArtifactPath}` : ''} (${res.detectedModules.length || 1} module(s): ${res.detectedModules.slice(0, 3).join(', ')}) -> added ${res.importedNode.label}.`,
      ]);
    } catch (err) {
      setOutputNotes((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] [ERROR] Import failed: ${(err as Error).message}`,
      ]);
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
    setActiveRail(section);
    if (section === 'projects') {
      navigate('/');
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
    if (section === 'settings') {
      if (viewMode === 'code') setViewMode('split');
      setRightTab('settings');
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
    (nodeId: string, focus: 'hw' | 'driver') => {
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

  return (
    <StudioShell
      allProjects={allProjects}
      activeProject={project}
      nodes={nodes}
      activeRail={activeRail}
      onSelectRail={handleSelectRail}
      viewMode={viewMode}
      onChangeViewMode={handleSwitchViewMode}
      projectMenuOpen={projectMenuOpen}
      onToggleProjectMenu={() => setProjectMenuOpen((v) => !v)}
      onCloseProjectMenu={() => setProjectMenuOpen(false)}
      onSelectProject={(pid) => navigate(`/projects/${pid}`)}
      onUploadBitHwh={() => fileInputRef.current?.click()}
      onBuildSdk={() => void handleRunVitis()}
      onFlashTarget={() => void handleFlash('jtag_pl')}
      onDeployRun={() => void handleFlash('jtag_all')}
      isBuildRunning={isBuildRunning}
      deviceConnected={serialConnected}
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
              nodes={nodes}
              project={project}
              collapsed={terminalCollapsed}
              onToggleCollapse={() => setTerminalCollapsed((c) => !c)}
              onSerialConnectionChange={(connected) => setSerialConnected(connected)}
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
                  isRunning={isBuildRunning}
                  onProbeSignal={(sig) =>
                    setOutputNotes((prev) => [
                      ...prev,
                      `[${new Date().toLocaleTimeString()}] [PROBE] ${sig}`,
                    ])
                  }
                />
              </div>

              <TerminalPanel
                activeTab={terminalTab}
                onChangeTab={setTerminalTab}
                logs={buildLogs}
                outputNotes={outputNotes}
                isRunning={isBuildRunning}
                nodes={nodes}
                project={project}
                collapsed={terminalCollapsed}
                onToggleCollapse={() => setTerminalCollapsed((c) => !c)}
                onSerialConnectionChange={(connected) => setSerialConnected(connected)}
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
              {/* Right Panel Top Tabs */}
              <div className="h-9 px-2 border-b border-slate-200 bg-[#F8F9FB] flex items-center justify-between gap-1 shrink-0 overflow-x-auto">
                <div className="flex items-center gap-1">
                  {viewMode === 'graph' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setRightTab('pinout')}
                        className={`px-2.5 py-1 rounded text-[12px] font-medium whitespace-nowrap ${
                          rightTab === 'pinout'
                            ? 'bg-white text-slate-900 font-semibold border border-slate-200'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Board &amp; Pinout View
                      </button>
                      <button
                        type="button"
                        onClick={() => setRightTab('code')}
                        className={`px-2.5 py-1 rounded text-[12px] font-medium whitespace-nowrap ${
                          rightTab === 'code'
                            ? 'bg-white text-slate-900 font-semibold border border-slate-200'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Code Representation
                      </button>
                      <button
                        type="button"
                        onClick={() => setRightTab('settings')}
                        className={`px-2.5 py-1 rounded text-[12px] font-medium whitespace-nowrap ${
                          rightTab === 'settings'
                            ? 'bg-white text-slate-900 font-semibold border border-slate-200'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Target &amp; Flash Settings
                      </button>
                    </>
                  ) : (
                    <>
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
                        <span>Code: {codegen.cFilename}</span>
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
                        onClick={() => setRightTab('settings')}
                        className={`px-2.5 py-1 rounded text-[12px] font-medium whitespace-nowrap ${
                          rightTab === 'settings'
                            ? 'bg-white text-slate-900 font-semibold border border-slate-200'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Target &amp; Flash Settings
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
                    </>
                  )}
                </div>

                {rightTab === 'pinout' && (
                  <span className="text-[11px] font-semibold text-[#353004] bg-[#F6EEB8] border border-[#CFB904] rounded px-2 py-0.5 whitespace-nowrap shrink-0">
                    {pins.length} active pins (EBAZ4205)
                  </span>
                )}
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

                {rightTab === 'settings' && (
                  <TargetSettingsPanel
                    project={project}
                    builds={builds}
                    onSaveProject={async (patch) => {
                      const res = await api.updateProject(project.id, patch);
                      setProject(res.project);
                      setCodegen(res.codegen);
                    }}
                    onSelectBuildLogs={(logs) => {
                      setBuildLogs(logs.split('\n'));
                      setTerminalTab('build');
                      setTerminalCollapsed(false);
                    }}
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
    </StudioShell>
  );
}
