import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Spinner } from '@fluentui/react-components';
import {
  ArrowSync16Regular,
  ArrowUpload16Regular,
  ChevronDown16Regular,
  Code16Regular,
  DeveloperBoard20Regular,
  DeveloperBoard24Regular,
  Flash16Regular,
  Flow16Regular,
  Flow20Regular,
  Folder20Regular,
  LayoutColumnTwo16Regular,
  Play16Regular,
  PlugConnected20Regular,
  Pulse20Regular,
  Settings20Regular,
  Wrench16Regular,
} from '@fluentui/react-icons';
import { api } from '../api/client';
import type { ProjectRecord, SchematicNode, ToolchainStatusResponse } from '../shared/types';

export type RailSection = 'projects' | 'graph' | 'pins' | 'serial' | 'telemetry' | 'settings';
export type ViewMode = 'graph' | 'split' | 'code';

interface StudioShellProps {
  allProjects: ProjectRecord[];
  activeProject: ProjectRecord | null;
  nodes?: SchematicNode[];
  activeRail: RailSection;
  onSelectRail: (section: RailSection) => void;
  viewMode?: ViewMode;
  onChangeViewMode?: (mode: ViewMode) => void;
  projectMenuOpen: boolean;
  onToggleProjectMenu: () => void;
  onCloseProjectMenu: () => void;
  onSelectProject: (projectId: number) => void;
  onUploadBitHwh?: () => void;
  onForceRebuildVivado?: () => void;
  onBuildSdk?: () => void;
  onFlashTarget?: () => void;
  onDeployRun?: () => void;
  isBuildRunning?: boolean;
  hasBitstream?: boolean;
  hasSdkElf?: boolean;
  activeBuildStage?: 'vivado' | 'vitis' | 'jtag_pl' | 'jtag_all' | null;
  deviceConnected?: boolean;
  rightActionsExtra?: ReactNode;
  sidebarDrawer?: ReactNode;
  children: ReactNode;
}

export default function StudioShell({
  allProjects,
  activeProject,
  nodes = [],
  activeRail,
  onSelectRail,
  viewMode = 'split',
  onChangeViewMode,
  projectMenuOpen,
  onToggleProjectMenu,
  onCloseProjectMenu,
  onSelectProject,
  onUploadBitHwh,
  onForceRebuildVivado,
  onBuildSdk,
  onFlashTarget,
  onDeployRun,
  isBuildRunning = false,
  hasBitstream = true,
  hasSdkElf = true,
  activeBuildStage = null,
  deviceConnected = false,
  rightActionsExtra,
  sidebarDrawer,
  children,
}: StudioShellProps) {
  const navigate = useNavigate();
  const [toolchainStatus, setToolchainStatus] = useState<ToolchainStatusResponse | null>(null);
  const [deployMenuOpen, setDeployMenuOpen] = useState(false);
  const deployMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isBuildRunning) {
      setDeployMenuOpen(false);
    }
  }, [isBuildRunning]);

  useEffect(() => {
    if (!deployMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (deployMenuRef.current && !deployMenuRef.current.contains(e.target as Node)) {
        setDeployMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDeployMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [deployMenuOpen]);

  useEffect(() => {
    let cancelled = false;
    api
      .getToolchainStatus()
      .then((res) => {
        if (!cancelled) setToolchainStatus(res);
      })
      .catch(() => {
        // ignore footer probe failure
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Static CMA buffer total configured in schematic nodes (not a live board reading)
  const totalBufBytes = nodes.reduce((acc, n) => {
    const raw = n.config?.bufferSize ? Number(n.config.bufferSize) : 0;
    return acc + (Number.isFinite(raw) ? raw : 0);
  }, 0);
  const cmaAllocatedMb = totalBufBytes > 0 ? Math.max(1, totalBufBytes / (1024 * 1024)) : 0;
  const cmaPct = ((cmaAllocatedMb / 256) * 100).toFixed(1);

  const railButtons: Array<{ id: RailSection; title: string; icon: ReactNode }> = [
    { id: 'projects', title: 'Projects Dashboard', icon: <Folder20Regular /> },
    { id: 'graph', title: 'Schematic Graph Editor', icon: <Flow20Regular /> },
    { id: 'pins', title: 'EBAZ4205 Pin Planner', icon: <DeveloperBoard20Regular /> },
    { id: 'serial', title: 'Serial Client (UART1)', icon: <PlugConnected20Regular /> },
    { id: 'telemetry', title: 'Waveform & FFT Scope', icon: <Pulse20Regular /> },
  ];

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#F8F9FB] text-slate-900">
      {/* Unified Studio Top Header — Fluent UI macOS Yellow */}
      <header className="h-12 bg-[#EAD971] border-b-[3px] border-[#CFB904] px-3 flex items-center justify-between gap-3 shrink-0 z-30 shadow-[0_1px_2px_rgba(73,65,7,0.12)]">
        {/* Left: Brand + Active Project Dropdown + Target Context */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => navigate('/projects')}
            className="flex items-center gap-2 text-left hover:opacity-85 shrink-0"
            title="Projects Dashboard"
          >
            <div className="w-7 h-7 rounded bg-[#CFB904] border border-[#9E8D03] flex items-center justify-center text-[#1F1B06] shadow-2xs">
              <DeveloperBoard24Regular className="w-5 h-5" />
            </div>
            <div className="leading-none">
              <div className="text-[13px] font-semibold text-[#1F1B06] whitespace-nowrap">
                ZYNQ Programmable Studio
              </div>
              <div className="text-[10.5px] font-medium text-[#494107]">Projects</div>
            </div>
          </button>

          {activeRail !== 'projects' && (
            <>
              <div className="h-6 w-px bg-[#BFA90C]/70 shrink-0" />

              {/* Project Selector Dropdown */}
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={onToggleProjectMenu}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#F7EEB2]/85 border border-[#BFA90C] hover:bg-white text-[12.5px] font-medium text-[#1F1B06] whitespace-nowrap transition-colors"
                >
                  <span>
                    {activeProject ? `${activeProject.name}.hwh` : 'All Workspaces'}
                  </span>
                  <ChevronDown16Regular className="text-[#494107]" />
                </button>

                {projectMenuOpen && (
                  <div
                    className="absolute left-0 mt-1 w-60 bg-white border border-[#DFCE61] rounded-md shadow-lg py-1 z-50"
                    onMouseLeave={onCloseProjectMenu}
                  >
                    {allProjects.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          onCloseProjectMenu();
                          onSelectProject(p.id);
                        }}
                        className={`w-full text-left px-3 py-1.5 text-[12px] hover:bg-[#FAF5D4] flex items-center justify-between ${
                          activeProject?.id === p.id
                            ? 'font-semibold text-[#353004] bg-[#F6EEB8]'
                            : 'text-slate-700'
                        }`}
                      >
                        <span className="truncate">{p.name}.hwh</span>
                        <span className="text-[10px] text-slate-500">{p.status}</span>
                      </button>
                    ))}
                    <div className="border-t border-slate-100 mt-1 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          onCloseProjectMenu();
                          navigate('/projects');
                        }}
                        className="w-full text-left px-3 py-1.5 text-[12px] text-[#494107] hover:bg-[#FAF5D4] font-semibold"
                      >
                        Open Projects Dashboard...
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Center: View Mode Segmented Tabs (Canvas / Studio page only) */}
        {onChangeViewMode && (
          <div className="inline-flex items-stretch h-[28px] bg-white border border-[#9E8D03] rounded-md overflow-hidden divide-x divide-[#DFD27A] shrink-0 shadow-2xs">
            <button
              type="button"
              onClick={() => onChangeViewMode('graph')}
              className={`inline-flex items-center justify-center gap-1.5 h-full px-3 text-[12px] transition-colors whitespace-nowrap ${
                viewMode === 'graph'
                  ? 'bg-[#1F1B06] text-[#FAF5D4] font-semibold'
                  : 'bg-white text-[#1F1B06] font-medium hover:bg-[#FAF5D4]/70'
              }`}
            >
              <Flow16Regular className="w-4 h-4 shrink-0" />
              <span>Node</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeViewMode('split')}
              className={`inline-flex items-center justify-center gap-1.5 h-full px-3 text-[12px] transition-colors whitespace-nowrap ${
                viewMode === 'split'
                  ? 'bg-[#1F1B06] text-[#FAF5D4] font-semibold'
                  : 'bg-white text-[#1F1B06] font-medium hover:bg-[#FAF5D4]/70'
              }`}
            >
              <LayoutColumnTwo16Regular className="w-4 h-4 shrink-0" />
              <span>Split</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeViewMode('code')}
              className={`inline-flex items-center justify-center gap-1.5 h-full px-3 text-[12px] transition-colors whitespace-nowrap ${
                viewMode === 'code'
                  ? 'bg-[#1F1B06] text-[#FAF5D4] font-semibold'
                  : 'bg-white text-[#1F1B06] font-medium hover:bg-[#FAF5D4]/70'
              }`}
            >
              <Code16Regular className="w-4 h-4 shrink-0" />
              <span>Code</span>
            </button>
          </div>
        )}

        {/* Right: Action Buttons */}
        <div className="flex items-center gap-1.5 shrink-0">
          {onBuildSdk && (
            <button
              type="button"
              disabled={isBuildRunning || !hasBitstream}
              onClick={onBuildSdk}
              title={
                !hasBitstream
                  ? 'Generate the Vivado bitstream (or upload a .bit/.hwh file) first before building the C/C++ SDK'
                  : 'Build FreeRTOS C/C++ firmware ELF and BOOT.BIN'
              }
              className="inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded text-[12px] font-semibold transition-colors whitespace-nowrap"
              style={{
                backgroundColor:
                  activeBuildStage === 'vitis' ? '#FAF5D4' : 'rgba(255, 252, 232, 0.92)',
                color: '#1F1B06',
                border: `1px solid ${activeBuildStage === 'vitis' ? '#7D6F02' : '#9E8D03'}`,
                cursor:
                  activeBuildStage === 'vitis'
                    ? 'wait'
                    : isBuildRunning || !hasBitstream
                    ? 'not-allowed'
                    : 'pointer',
                opacity:
                  (isBuildRunning && activeBuildStage !== 'vitis') ||
                  (!hasBitstream && activeBuildStage !== 'vitis')
                    ? 0.5
                    : 1,
              }}
            >
              {activeBuildStage === 'vitis' ? (
                <Spinner size="extra-tiny" />
              ) : (
                <Wrench16Regular className="w-4 h-4 shrink-0" />
              )}
              <span>{activeBuildStage === 'vitis' ? 'Building SDK...' : 'Build (C/C++ SDK)'}</span>
            </button>
          )}
          {(onDeployRun || onFlashTarget || onUploadBitHwh || onForceRebuildVivado) && (
            <div ref={deployMenuRef} className="relative inline-flex items-stretch shrink-0">
              <button
                type="button"
                disabled={isBuildRunning || !hasBitstream || !hasSdkElf}
                onClick={() => {
                  setDeployMenuOpen(false);
                  onDeployRun?.();
                }}
                title={
                  !hasBitstream
                    ? 'Generate the Vivado bitstream (or upload .bit/.hwh) and build the C/C++ SDK first'
                    : !hasSdkElf
                    ? 'Run "Build (C/C++ SDK)" first so ebaz_freertos.elf is ready before Deploy & Run'
                    : 'Deploy PL Bitstream + ps7_init + FreeRTOS ELF via Vitis XSCT JTAG'
                }
                className="inline-flex items-center gap-1.5 h-[28px] pl-2.5 pr-2 rounded-l text-[12px] font-semibold transition-colors whitespace-nowrap"
                style={{
                  backgroundColor: '#1F1B06',
                  color: '#FAF5D4',
                  border: '1px solid #1F1B06',
                  cursor:
                    activeBuildStage === 'jtag_all' || activeBuildStage === 'jtag_pl'
                      ? 'wait'
                      : isBuildRunning || !hasBitstream || !hasSdkElf
                      ? 'not-allowed'
                      : 'pointer',
                  opacity:
                    (isBuildRunning &&
                      activeBuildStage !== 'jtag_all' &&
                      activeBuildStage !== 'jtag_pl') ||
                    ((!hasBitstream || !hasSdkElf) &&
                      activeBuildStage !== 'jtag_all' &&
                      activeBuildStage !== 'jtag_pl')
                      ? 0.45
                      : 1,
                }}
              >
                {activeBuildStage === 'jtag_all' || activeBuildStage === 'jtag_pl' ? (
                  <Spinner size="extra-tiny" />
                ) : (
                  <Play16Regular className="w-4 h-4 shrink-0" />
                )}
                <span>
                  {activeBuildStage === 'jtag_all'
                    ? 'Deploying...'
                    : activeBuildStage === 'jtag_pl'
                    ? 'Programming PL...'
                    : 'Deploy & Run'}
                </span>
              </button>

              {(onFlashTarget || onUploadBitHwh || onForceRebuildVivado) && (
                <button
                  type="button"
                  disabled={isBuildRunning}
                  aria-label="More deploy and bitstream actions"
                  aria-haspopup="menu"
                  aria-expanded={deployMenuOpen}
                  onClick={() => setDeployMenuOpen((o) => !o)}
                  title="More actions: Program PL, Upload .bit/.hwh, Rebuild Bitstream (Full)"
                  className="inline-flex items-center justify-center h-[28px] w-[24px] rounded-r transition-colors"
                  style={{
                    backgroundColor: deployMenuOpen ? '#353004' : '#1F1B06',
                    color: '#FAF5D4',
                    border: '1px solid #1F1B06',
                    borderLeft: '1px solid rgba(250, 245, 212, 0.25)',
                    cursor: isBuildRunning ? 'not-allowed' : 'pointer',
                    opacity: isBuildRunning ? 0.55 : 1,
                  }}
                >
                  <ChevronDown16Regular className="w-3.5 h-3.5" />
                </button>
              )}

              {deployMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-[calc(100%+4px)] w-56 rounded-md bg-white border border-slate-200 shadow-lg py-1 z-50"
                >
                  {onFlashTarget && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!hasBitstream}
                      title={
                        !hasBitstream
                          ? 'Generate the Vivado bitstream (or upload a .bit file) first'
                          : 'Program PL bitstream (.bit) only via Vivado Hardware Manager JTAG'
                      }
                      onClick={() => {
                        setDeployMenuOpen(false);
                        onFlashTarget();
                      }}
                      className={`w-full px-3 py-1.5 text-left flex items-start gap-2.5 transition-colors ${
                        hasBitstream
                          ? 'hover:bg-[#FAF5D4]/70 cursor-pointer'
                          : 'opacity-45 cursor-not-allowed'
                      }`}
                    >
                      <Flash16Regular className="w-4 h-4 text-[#494107] mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[12px] font-semibold text-slate-900 leading-tight">
                          Program PL
                        </div>
                        <div className="text-[10.5px] text-slate-500 leading-tight mt-0.5">
                          {hasBitstream
                            ? 'Flash bitstream (.bit) only'
                            : 'Requires bitstream (.bit) first'}
                        </div>
                      </div>
                    </button>
                  )}
                  {onFlashTarget && onUploadBitHwh && (
                    <div className="my-1 border-t border-slate-100" />
                  )}
                  {onUploadBitHwh && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setDeployMenuOpen(false);
                        onUploadBitHwh();
                      }}
                      className="w-full px-3 py-1.5 text-left hover:bg-[#FAF5D4]/70 flex items-start gap-2.5 transition-colors"
                    >
                      <ArrowUpload16Regular className="w-4 h-4 text-[#494107] mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[12px] font-semibold text-slate-900 leading-tight">
                          Upload .bit/.hwh
                        </div>
                        <div className="text-[10.5px] text-slate-500 leading-tight mt-0.5">
                          Import prebuilt bitstream / handoff
                        </div>
                      </div>
                    </button>
                  )}
                  {onForceRebuildVivado && (onUploadBitHwh || onFlashTarget) && (
                    <div className="my-1 border-t border-slate-100" />
                  )}
                  {onForceRebuildVivado && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setDeployMenuOpen(false);
                        onForceRebuildVivado();
                      }}
                      title="Bypass all Vivado caches and run full synthesis, place & route, and bitstream generation from scratch"
                      className="w-full px-3 py-1.5 text-left hover:bg-[#FAF5D4]/70 flex items-start gap-2.5 transition-colors"
                    >
                      <ArrowSync16Regular className="w-4 h-4 text-[#494107] mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[12px] font-semibold text-slate-900 leading-tight">
                          Rebuild Bitstream (Full)
                        </div>
                        <div className="text-[10.5px] text-slate-500 leading-tight mt-0.5">
                          Ignore cache &amp; rebuild PL from scratch
                        </div>
                      </div>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          {rightActionsExtra && (
            <>
              <div className="h-4 w-px bg-[#9E8D03]/45 mx-0.5 shrink-0" />
              {rightActionsExtra}
            </>
          )}
        </div>
      </header>

      {/* Main Shell Body: Left Icon Rail + Left Drawer + Main Content */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <div className="flex h-full shrink-0 bg-white border-r border-slate-200 select-none">
          {/* Left Icon Rail (always present across Dashboard and Studio) */}
          <aside className="w-11 bg-[#F8F9FB] border-r border-slate-200 flex flex-col items-center justify-between py-2.5 shrink-0">
            <div className="flex flex-col items-center gap-1.5 w-full px-1">
              {railButtons.map((btn) => {
                const isActive = activeRail === btn.id;
                return (
                  <button
                    key={btn.id}
                    type="button"
                    title={btn.title}
                    onClick={() => onSelectRail(btn.id)}
                    className={`w-8 h-8 rounded-md flex items-center justify-center transition-colors ${
                      isActive
                        ? 'bg-[#F6EEB8] text-[#353004] border border-[#CFB904]'
                        : 'text-slate-500 hover:text-[#353004] hover:bg-[#FAF5D4]'
                    }`}
                  >
                    {btn.icon}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              title="Target & Flash Settings"
              onClick={() => onSelectRail('settings')}
              className={`w-8 h-8 rounded-md flex items-center justify-center transition-colors ${
                activeRail === 'settings'
                  ? 'bg-[#F6EEB8] text-[#353004] border border-[#CFB904]'
                  : 'text-slate-500 hover:text-[#353004] hover:bg-[#FAF5D4]'
              }`}
            >
              <Settings20Regular />
            </button>
          </aside>

          {/* Contextual Left Sidebar Drawer */}
          {sidebarDrawer}
        </div>

        {/* Main Content Viewport */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          {children}
        </div>
      </div>

      {/* Unified Footer Status Bar */}
      <footer className="h-7 bg-[#FCFAEB] border-t border-[#E3D46C] px-3 flex items-center justify-between text-[11px] text-[#494107] tabular-nums shrink-0 z-30">
        <div className="flex items-center gap-2.5 truncate">
          {activeProject ? (
            <>
              <span>
                CMA Config: {cmaAllocatedMb.toFixed(2)} MB / 256 MB ({cmaPct}%)
              </span>
              <span aria-hidden="true" className="text-slate-300">
                |
              </span>
              <span>
                Device: {deviceConnected ? 'USB-UART Connected' : 'Not connected'}
              </span>
              <span aria-hidden="true" className="text-slate-300">
                |
              </span>
              <span>
                JTAG Probe: {activeProject.jtagServer || 'tcp:127.0.0.1:3121'} • Serial: {activeProject.uartPort}
              </span>
            </>
          ) : (
            <>
              <span>Workspaces: {allProjects.length}</span>
              <span aria-hidden="true" className="text-slate-300">
                |
              </span>
              <span>Target Board: EBAZ4205 (XC7Z010-CLG400)</span>
              <span aria-hidden="true" className="text-slate-300">
                |
              </span>
              <span>Probe: Xilinx hw_server JTAG • Serial: USB-UART</span>
            </>
          )}
        </div>

        <div className="hidden md:block text-slate-500 whitespace-nowrap">
          {(() => {
            const modeLabel = activeProject
              ? activeProject.toolchainMode === 'real'
                ? 'Mode: Real CLI'
                : 'Mode: Mock Runner'
              : 'EBAZ4205 Studio';
            const viv = toolchainStatus?.tools.vivado;
            const xsct = toolchainStatus?.tools.xsct;
            const hwSrv = toolchainStatus?.tools.hwServer;
            const hostSummary = !toolchainStatus
              ? 'Probing local Xilinx CLI...'
              : viv?.available || xsct?.available || hwSrv?.available
              ? [
                  viv?.available ? `Vivado ${viv.version || 'OK'}` : null,
                  xsct?.available ? `XSCT ${xsct.version || 'OK'}` : null,
                  hwSrv?.available ? 'hw_server' : null,
                ]
                  .filter(Boolean)
                  .join(' + ')
              : 'No Xilinx CLI on Host';
            return `${modeLabel} • ${hostSummary} • FreeRTOS v10.4.3 • Orthogonal Interconnect Schematic`;
          })()}
        </div>
      </footer>
    </div>
  );
}
