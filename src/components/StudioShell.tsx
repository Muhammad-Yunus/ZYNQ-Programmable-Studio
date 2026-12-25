import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Spinner } from '@fluentui/react-components';
import {
  ArrowUpload16Regular,
  ChevronDown16Regular,
  DeveloperBoard20Regular,
  DeveloperBoard24Regular,
  Flash16Regular,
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
  onBuildSdk?: () => void;
  onFlashTarget?: () => void;
  onDeployRun?: () => void;
  isBuildRunning?: boolean;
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
  onBuildSdk,
  onFlashTarget,
  onDeployRun,
  isBuildRunning = false,
  activeBuildStage = null,
  deviceConnected = false,
  rightActionsExtra,
  sidebarDrawer,
  children,
}: StudioShellProps) {
  const navigate = useNavigate();
  const [toolchainStatus, setToolchainStatus] = useState<ToolchainStatusResponse | null>(null);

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
            onClick={() => navigate('/')}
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
                          navigate('/');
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
          <div className="flex items-center bg-[#DEC94A] border border-[#BFA90C] rounded-md p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => onChangeViewMode('graph')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium transition-colors whitespace-nowrap ${
                viewMode === 'graph'
                  ? 'bg-white text-[#1F1B06] font-semibold shadow-2xs'
                  : 'text-[#353004] hover:bg-[#FAF5D4]/60'
              }`}
            >
              <span>Node Graph</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeViewMode('split')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium transition-colors whitespace-nowrap ${
                viewMode === 'split'
                  ? 'bg-white text-[#1F1B06] font-semibold shadow-2xs'
                  : 'text-[#353004] hover:bg-[#FAF5D4]/60'
              }`}
            >
              <LayoutColumnTwo16Regular />
              <span>Split</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeViewMode('code')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium transition-colors whitespace-nowrap ${
                viewMode === 'code'
                  ? 'bg-white text-[#1F1B06] font-semibold shadow-2xs'
                  : 'text-[#353004] hover:bg-[#FAF5D4]/60'
              }`}
            >
              <span>Code</span>
            </button>
          </div>
        )}

        {/* Right: Action Buttons */}
        <div className="flex items-center gap-1.5 shrink-0">
          {rightActionsExtra}
          {onUploadBitHwh && (
            <Button
              size="small"
              appearance="outline"
              icon={<ArrowUpload16Regular />}
              onClick={onUploadBitHwh}
              style={{
                backgroundColor: 'rgba(255, 252, 232, 0.9)',
                color: '#1F1B06',
                borderColor: '#9E8D03',
              }}
            >
              <span className="whitespace-nowrap">Upload .bit/.hwh</span>
            </Button>
          )}
          {onBuildSdk && (
            <Button
              size="small"
              appearance="outline"
              icon={activeBuildStage === 'vitis' ? <Spinner size="extra-tiny" /> : <Wrench16Regular />}
              disabled={isBuildRunning}
              onClick={onBuildSdk}
              style={{
                backgroundColor:
                  activeBuildStage === 'vitis' ? '#FAF5D4' : 'rgba(255, 252, 232, 0.9)',
                color: '#1F1B06',
                borderColor: activeBuildStage === 'vitis' ? '#7D6F02' : '#9E8D03',
                cursor: activeBuildStage === 'vitis' ? 'wait' : isBuildRunning ? 'not-allowed' : 'pointer',
                opacity: isBuildRunning && activeBuildStage !== 'vitis' ? 0.55 : 1,
              }}
            >
              <span className="whitespace-nowrap">
                {activeBuildStage === 'vitis' ? 'Building SDK...' : 'Build (C/C++ SDK)'}
              </span>
            </Button>
          )}
          {onFlashTarget && (
            <Button
              size="small"
              appearance="outline"
              icon={activeBuildStage === 'jtag_pl' ? <Spinner size="extra-tiny" /> : <Flash16Regular />}
              disabled={isBuildRunning}
              onClick={onFlashTarget}
              title="Program PL Bitstream (.bit) via Xilinx JTAG Debug Probe (Vivado Hardware Manager / hw_server)"
              style={{
                backgroundColor: '#353004',
                color: '#FCFAEB',
                borderColor: '#353004',
                cursor: activeBuildStage === 'jtag_pl' ? 'wait' : isBuildRunning ? 'not-allowed' : 'pointer',
                opacity: isBuildRunning && activeBuildStage !== 'jtag_pl' ? 0.55 : 1,
              }}
            >
              <span className="whitespace-nowrap">
                {activeBuildStage === 'jtag_pl' ? 'Programming PL...' : 'Program PL (JTAG)'}
              </span>
            </Button>
          )}
          {onDeployRun && (
            <Button
              size="small"
              appearance="primary"
              icon={activeBuildStage === 'jtag_all' ? <Spinner size="extra-tiny" /> : <Play16Regular />}
              disabled={isBuildRunning}
              onClick={onDeployRun}
              title="Deploy PL Bitstream + ps7_init + FreeRTOS ELF via Vitis XSCT JTAG Debug Probe"
              style={{
                backgroundColor: '#1F1B06',
                color: '#FAF5D4',
                borderColor: '#1F1B06',
                cursor: activeBuildStage === 'jtag_all' ? 'wait' : isBuildRunning ? 'not-allowed' : 'pointer',
                opacity: isBuildRunning && activeBuildStage !== 'jtag_all' ? 0.55 : 1,
              }}
            >
              <span className="whitespace-nowrap">
                {activeBuildStage === 'jtag_all' ? 'Deploying...' : 'Deploy & Run (JTAG)'}
              </span>
            </Button>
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
