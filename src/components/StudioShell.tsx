import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@fluentui/react-components';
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

  // Real calculated CMA heap & IRQ rate from active project's nodes
  const totalBufBytes = nodes.reduce((acc, n) => {
    const raw = n.config?.bufferSize ? Number(n.config.bufferSize) : 0;
    return acc + (Number.isFinite(raw) ? raw : 0);
  }, 0);
  const cmaAllocatedMb = totalBufBytes > 0 ? Math.max(1, totalBufBytes / (1024 * 1024)) : 0;
  const cmaPct = ((cmaAllocatedMb / 256) * 100).toFixed(1);

  const dmaNode = nodes.find((n) => n.type === 'dma_controller');
  const clkMhz = activeProject?.clockFreqMhz || 50;
  const dmaBufBytes = Number(dmaNode?.config?.bufferSize || 65536);
  const computedIrqPerSec =
    activeProject?.status === 'deployed' && dmaBufBytes > 0
      ? Math.round((clkMhz * 1_000_000) / Math.max(1024, dmaBufBytes / 2.5))
      : 0;

  const railButtons: Array<{ id: RailSection; title: string; icon: ReactNode }> = [
    { id: 'projects', title: 'Projects Dashboard', icon: <Folder20Regular /> },
    { id: 'graph', title: 'Schematic Graph Editor', icon: <Flow20Regular /> },
    { id: 'pins', title: 'EBAZ4205 Pin Planner', icon: <DeveloperBoard20Regular /> },
    { id: 'serial', title: 'Serial Client (UART1)', icon: <PlugConnected20Regular /> },
    { id: 'telemetry', title: 'DSP & FFT Preview', icon: <Pulse20Regular /> },
  ];

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#F8F9FB] text-slate-900">
      {/* Unified Studio Top Header */}
      <header className="h-12 bg-white border-b border-slate-200 px-3 flex items-center justify-between gap-3 shrink-0 z-30">
        {/* Left: Brand + Active Project Dropdown + Target Context */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="flex items-center gap-2 text-left hover:opacity-80 shrink-0"
            title="Projects Dashboard"
          >
            <div className="w-7 h-7 rounded bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-600">
              <DeveloperBoard24Regular className="w-5 h-5" />
            </div>
            <div className="leading-none">
              <div className="text-[13px] font-semibold text-slate-900 whitespace-nowrap">
                ZYNQ Programmable Studio
              </div>
              <div className="text-[10.5px] text-slate-500">Projects</div>
            </div>
          </button>

          <div className="h-6 w-px bg-slate-200 shrink-0" />

          {/* Project Selector Dropdown */}
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={onToggleProjectMenu}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-white border border-slate-200 hover:bg-slate-50 text-[12.5px] font-medium text-slate-900 whitespace-nowrap"
            >
              <span>
                {activeProject ? `${activeProject.name}.hwh` : 'All Workspaces'}
              </span>
              <ChevronDown16Regular className="text-slate-500" />
            </button>

            {projectMenuOpen && (
              <div
                className="absolute left-0 mt-1 w-60 bg-white border border-slate-200 rounded-md shadow-lg py-1 z-50"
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
                    className={`w-full text-left px-3 py-1.5 text-[12px] hover:bg-slate-50 flex items-center justify-between ${
                      activeProject?.id === p.id
                        ? 'font-semibold text-blue-700 bg-blue-50/50'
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
                    className="w-full text-left px-3 py-1.5 text-[12px] text-blue-600 hover:bg-slate-50 font-medium"
                  >
                    Open Projects Dashboard...
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Center: View Mode Segmented Tabs */}
        {onChangeViewMode ? (
          <div className="flex items-center bg-slate-100 border border-slate-200 rounded-md p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => onChangeViewMode('graph')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium transition-colors whitespace-nowrap ${
                viewMode === 'graph'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>Node Graph</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeViewMode('split')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium transition-colors whitespace-nowrap ${
                viewMode === 'split'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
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
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>Code</span>
            </button>
          </div>
        ) : (
          <div className="hidden md:flex items-center bg-slate-100 border border-slate-200 rounded-md p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => allProjects[0] && onSelectProject(allProjects[0].id)}
              disabled={allProjects.length === 0}
              className="px-2.5 py-1 rounded text-[12px] font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
            >
              Node Graph
            </button>
            <button
              type="button"
              onClick={() => allProjects[0] && onSelectProject(allProjects[0].id)}
              disabled={allProjects.length === 0}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
            >
              <LayoutColumnTwo16Regular />
              <span>Split</span>
            </button>
            <button
              type="button"
              onClick={() => allProjects[0] && onSelectProject(allProjects[0].id)}
              disabled={allProjects.length === 0}
              className="px-2.5 py-1 rounded text-[12px] font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
            >
              Code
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
            >
              <span className="whitespace-nowrap">Upload .bit/.hwh</span>
            </Button>
          )}
          {onBuildSdk && (
            <Button
              size="small"
              appearance="outline"
              icon={<Wrench16Regular />}
              disabled={isBuildRunning}
              onClick={onBuildSdk}
            >
              <span className="whitespace-nowrap">Build (C/C++ SDK)</span>
            </Button>
          )}
          {onFlashTarget && (
            <Button
              size="small"
              appearance="outline"
              icon={<Flash16Regular />}
              disabled={isBuildRunning}
              onClick={onFlashTarget}
              title="Program PL Bitstream (.bit) via Xilinx JTAG Debug Probe (Vivado Hardware Manager / hw_server)"
              style={{
                backgroundColor: '#1E293B',
                color: '#FFFFFF',
                borderColor: '#1E293B',
              }}
            >
              <span className="whitespace-nowrap">Program PL (JTAG)</span>
            </Button>
          )}
          {onDeployRun && (
            <Button
              size="small"
              appearance="primary"
              icon={<Play16Regular />}
              disabled={isBuildRunning}
              onClick={onDeployRun}
              title="Deploy PL Bitstream + ps7_init + FreeRTOS ELF via Vitis XSCT JTAG Debug Probe"
              style={{
                backgroundColor: '#0F172A',
                borderColor: '#0F172A',
              }}
            >
              <span className="whitespace-nowrap">Deploy &amp; Run (JTAG)</span>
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
                        ? 'bg-blue-50 text-blue-600 border border-blue-200'
                        : 'text-slate-500 hover:text-slate-900 hover:bg-slate-200/60'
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
                  ? 'bg-blue-50 text-blue-600 border border-blue-200'
                  : 'text-slate-500 hover:text-slate-900 hover:bg-slate-200/60'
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
      <footer className="h-7 bg-white border-t border-slate-200 px-3 flex items-center justify-between text-[11px] text-slate-600 tabular-nums shrink-0 z-30">
        <div className="flex items-center gap-2.5 truncate">
          {activeProject ? (
            <>
              <span>
                CMA Heap: {cmaAllocatedMb.toFixed(2)} MB / 256 MB ({cmaPct}%)
              </span>
              <span aria-hidden="true" className="text-slate-300">
                |
              </span>
              <span>
                IRQ: {computedIrqPerSec > 0 ? `${computedIrqPerSec.toLocaleString()}/s` : '0/s (Standby)'}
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
            return `${modeLabel} • ${hostSummary} • FreeRTOS v10.4.3 • Cubic Bezier Schematic`;
          })()}
        </div>
      </footer>
    </div>
  );
}
