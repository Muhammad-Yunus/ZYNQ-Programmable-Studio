import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Button,
  Card,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  Input,
  Option,
  Spinner,
  Textarea,
} from '@fluentui/react-components';
import {
  Add20Regular,
  Board20Regular,
  CheckmarkCircle16Filled,
  Clock16Regular,
  Copy20Regular,
  Delete20Regular,
  FolderOpen20Regular,
  PlugConnected20Regular,
  Search16Regular,
  Wrench20Regular,
} from '@fluentui/react-icons';
import { api } from '../api/client';
import StudioShell, { type RailSection } from '../components/StudioShell';
import { PRESET_PROJECTS } from '../shared/presetProjects';
import type { ProjectRecord, ProjectStatus } from '../shared/types';

function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return 'Not built yet';
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(iso).toLocaleDateString();
}

const STATUS_META: Record<ProjectStatus, { label: string; colorClass: string }> = {
  deployed: { label: 'Deployed', colorClass: 'text-emerald-700' },
  bitstream_ready: { label: 'Bitstream Ready', colorClass: 'text-[#645905]' },
  draft: { label: 'Draft', colorClass: 'text-slate-600' },
};

export default function ProjectDashboard() {
  const navigate = useNavigate();
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ProjectStatus>('all');
  const [runnerMode, setRunnerMode] = useState<'mock' | 'real'>('mock');
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);

  // Create Modal state
  const [isNewOpen, setIsNewOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newTemplate, setNewTemplate] = useState<string>('axi_gpio_led_blink');
  const [newSshHost, setNewSshHost] = useState('192.168.1.100');
  const [newUartPort, setNewUartPort] = useState('/dev/ttyUSB0');
  const [creating, setCreating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listProjects();
      setProjects(list);
      if (list[0]?.toolchainMode) {
        setRunnerMode(list[0].toolchainMode);
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  const counts = useMemo(
    () => ({
      all: projects.length,
      deployed: projects.filter((p) => p.status === 'deployed').length,
      bitstream_ready: projects.filter((p) => p.status === 'bitstream_ready').length,
      draft: projects.filter((p) => p.status === 'draft').length,
    }),
    [projects]
  );

  const filteredProjects = useMemo(() => {
    return projects.filter((p) => {
      const matchesSearch =
        !search.trim() ||
        p.name.toLowerCase().includes(search.toLowerCase()) ||
        p.description.toLowerCase().includes(search.toLowerCase());
      const matchesStatus = statusFilter === 'all' || p.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [projects, search, statusFilter]);

  const handleToggleToolchain = async () => {
    const nextMode = runnerMode === 'mock' ? 'real' : 'mock';
    setRunnerMode(nextMode);
    await Promise.all(
      projects.map((p) => api.updateProject(p.id, { toolchainMode: nextMode }))
    );
  };

  const handleCreate = async () => {
    if (!newName.trim()) {
      setErrorMsg('Please enter a project name.');
      return;
    }
    setCreating(true);
    setErrorMsg(null);
    try {
      const created = await api.createProject({
        name: newName.trim(),
        description: newDesc.trim(),
        template: newTemplate,
        sshHost: newSshHost.trim(),
        uartPort: newUartPort.trim(),
      });
      setIsNewOpen(false);
      setNewName('');
      setNewDesc('');
      navigate(`/projects/${created.id}`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const openNewWithTemplate = (tpl: string) => {
    setErrorMsg(null);
    setNewTemplate(tpl);
    setIsNewOpen(true);
  };

  const handleDuplicate = async (id: number) => {
    await api.duplicateProject(id);
    await loadProjects();
  };

  const handleDelete = async (id: number) => {
    await api.deleteProject(id);
    await loadProjects();
  };

  const handleSelectRail = (section: RailSection) => {
    if (section === 'projects') return;
    const primary = projects[0];
    if (!primary) return;
    if (section === 'graph') navigate(`/projects/${primary.id}`);
    if (section === 'pins') navigate(`/projects/${primary.id}?tab=pins`);
    if (section === 'serial') navigate(`/projects/${primary.id}?tab=serial`);
    if (section === 'telemetry') navigate(`/projects/${primary.id}?tab=telemetry`);
    if (section === 'settings') navigate(`/projects/${primary.id}?tab=settings`);
  };

  const sidebarDrawer = (
    <aside className="w-[224px] flex flex-col bg-white h-full overflow-hidden">
      <div className="px-3 pt-2.5 pb-2 flex items-center justify-between border-b border-slate-100">
        <span className="text-[13px] font-semibold text-slate-900">Workspaces</span>
        <span className="text-[11px] font-mono text-slate-500 tabular-nums">
          {projects.length}
        </span>
      </div>

      <div className="px-2.5 py-2 border-b border-slate-100">
        <Input
          size="small"
          contentBefore={<Search16Regular className="text-slate-400" />}
          placeholder="Filter workspaces..."
          value={search}
          onChange={(_, d) => setSearch(d.value)}
          style={{ width: '100%', fontSize: 12 }}
        />
      </div>

      <div className="flex-1 overflow-y-auto px-2.5 py-2.5 space-y-4">
        {/* Status Filter List */}
        <div className="space-y-1">
          <div className="px-1.5 text-[11px] font-semibold text-slate-500">
            Project State
          </div>
          {(
            [
              { id: 'all', label: 'All Workspaces', count: counts.all },
              { id: 'deployed', label: 'Deployed', count: counts.deployed },
              { id: 'bitstream_ready', label: 'Bitstream Ready', count: counts.bitstream_ready },
              { id: 'draft', label: 'Draft', count: counts.draft },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setStatusFilter(item.id)}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[12px] transition-colors ${
                statusFilter === item.id
                  ? 'bg-[#F6EEB8] text-[#353004] font-semibold border border-[#CFB904]'
                  : 'text-slate-700 hover:bg-[#FAF5D4] border border-transparent'
              }`}
            >
              <span>{item.label}</span>
              <span className="font-mono text-[11px] tabular-nums">{item.count}</span>
            </button>
          ))}
        </div>

        {/* Quick Project Templates */}
        <div className="space-y-1.5">
          <div className="px-1.5 flex items-center justify-between text-[11px] font-semibold text-slate-500">
            <span>Preset Blueprints</span>
            <span className="font-mono tabular-nums">{PRESET_PROJECTS.length}</span>
          </div>
          <button
            type="button"
            onClick={() => openNewWithTemplate('empty')}
            className="w-full text-left px-2.5 py-1.5 bg-white border border-slate-200 rounded-md text-[11.5px] font-medium text-slate-800 hover:border-[#CFB904] hover:bg-[#FAF5D4] transition-colors"
          >
            + Empty EBAZ4205
          </button>
          {PRESET_PROJECTS.slice(0, 6).map((preset) => (
            <button
              key={preset.key}
              type="button"
              onClick={() => openNewWithTemplate(preset.key)}
              className="w-full text-left px-2.5 py-1.5 bg-white border border-slate-200 rounded-md text-[11.5px] font-medium text-slate-800 hover:border-[#CFB904] hover:bg-[#FAF5D4] transition-colors truncate"
              title={preset.title}
            >
              + {preset.name}
            </button>
          ))}
        </div>
      </div>
    </aside>
  );

  return (
    <StudioShell
      allProjects={projects}
      activeProject={null}
      activeRail="projects"
      onSelectRail={handleSelectRail}
      projectMenuOpen={projectMenuOpen}
      onToggleProjectMenu={() => setProjectMenuOpen((v) => !v)}
      onCloseProjectMenu={() => setProjectMenuOpen(false)}
      onSelectProject={(pid) => navigate(`/projects/${pid}`)}
      sidebarDrawer={sidebarDrawer}
      rightActionsExtra={
        <Button
          size="small"
          appearance="primary"
          icon={<Add20Regular />}
          onClick={() => openNewWithTemplate('adc_fft')}
          style={{ backgroundColor: '#1F1B06', color: '#FAF5D4', borderColor: '#1F1B06' }}
        >
          <span className="whitespace-nowrap">New Project</span>
        </Button>
      }
    >
      {/* Main Dashboard Scrollable Viewport */}
      <div className="flex-1 overflow-y-auto p-6 space-y-5 bg-[#F8F9FB]">
        {/* Toolchain Summary Strip */}
        <section className="bg-white border border-slate-200 rounded-lg p-3.5 grid grid-cols-1 md:grid-cols-3 gap-4 divide-y md:divide-y-0 md:divide-x divide-slate-200">
          <div className="flex items-center justify-between pr-0 md:pr-4">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-md bg-[#F6EEB8] border border-[#E3D46C] text-[#494107] flex items-center justify-center shrink-0">
                <Wrench20Regular />
              </div>
              <div>
                <div className="text-[12.5px] font-semibold text-slate-900">Vivado CLI</div>
                <div className="text-[11.5px] text-slate-500">
                  {runnerMode === 'mock'
                    ? 'Mock Synthesis & Bitstream Engine'
                    : 'Local Xilinx Vivado 2023.2 CLI'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleToggleToolchain}
              className="text-[11.5px] font-semibold text-[#645905] hover:text-[#353004] whitespace-nowrap"
            >
              {runnerMode === 'mock' ? 'Switch to Real' : 'Switch to Mock'}
            </button>
          </div>

          <div className="flex items-center justify-between pt-3 md:pt-0 md:px-4">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-md bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                <Board20Regular />
              </div>
              <div>
                <div className="text-[12.5px] font-semibold text-slate-900">Vitis SDK</div>
                <div className="text-[11.5px] text-slate-500">
                  arm-none-eabi-gcc · FreeRTOS v10.4.3
                </div>
              </div>
            </div>
            <span className="text-[11.5px] font-medium text-emerald-700 whitespace-nowrap">
              {runnerMode === 'mock' ? 'Mock Runner' : 'Local CLI'}
            </span>
          </div>

          <div className="flex items-center justify-between pt-3 md:pt-0 md:pl-4">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-md bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                <PlugConnected20Regular />
              </div>
              <div>
                <div className="text-[12.5px] font-semibold text-slate-900">
                  Target Board Link
                </div>
                <div className="text-[11.5px] text-slate-500 font-mono">
                  {projects[0]?.sshHost || '192.168.1.100'} · {projects[0]?.uartPort || '/dev/ttyUSB0'}
                </div>
              </div>
            </div>
            <span className="text-[11.5px] font-medium text-slate-700 whitespace-nowrap">
              XC7Z010
            </span>
          </div>
        </section>

        {/* Section Heading */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-[18px] font-semibold text-slate-900 tracking-tight">
              EBAZ4205 Zynq-7010 Workspaces
            </h1>
            <p className="text-[12.5px] text-slate-500">
              Open a hardware &amp; FreeRTOS project to edit its schematic, pin constraints, and firmware.
            </p>
          </div>
        </div>

        {/* Project Cards Grid */}
        {loading ? (
          <div className="py-16 flex justify-center">
            <Spinner label="Loading EBAZ4205 workspaces..." />
          </div>
        ) : filteredProjects.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-lg p-12 text-center space-y-3">
            <p className="text-[14px] font-semibold text-slate-800">
              No matching Zynq-7010 projects found
            </p>
            <p className="text-[12.5px] text-slate-500">
              Create a new EBAZ4205 hardware &amp; FreeRTOS project from a template to begin.
            </p>
            <Button
              appearance="primary"
              icon={<Add20Regular />}
              onClick={() => openNewWithTemplate('adc_fft')}
            >
              New Project
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredProjects.map((project) => {
              const statusInfo = STATUS_META[project.status] || STATUS_META.draft;
              return (
                <Card
                  key={project.id}
                  style={{
                    backgroundColor: '#FFFFFF',
                    border: '1px solid #E2E8F0',
                    borderRadius: '8px',
                    padding: '16px',
                    boxShadow: '0 1px 2px rgba(15,23,42,0.03)',
                  }}
                >
                  <div className="flex flex-col h-full justify-between gap-3.5">
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <h2
                          onClick={() => navigate(`/projects/${project.id}`)}
                          className="text-[15px] font-semibold text-slate-900 hover:text-[#645905] cursor-pointer truncate"
                        >
                          {project.name}
                        </h2>
                        <span
                          className={`inline-flex items-center gap-1 text-[11.5px] font-medium whitespace-nowrap shrink-0 ${statusInfo.colorClass}`}
                        >
                          <CheckmarkCircle16Filled />
                          {statusInfo.label}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 text-[11.5px] text-slate-500">
                        <span className="font-medium text-slate-700">EBAZ4205 (XC7Z010)</span>
                        <span aria-hidden="true">·</span>
                        <span>{project.osType}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{project.clockFreqMhz} MHz</span>
                      </div>

                      <p className="text-[12.5px] text-slate-600 leading-relaxed line-clamp-2 min-h-[38px]">
                        {project.description || 'Custom Zynq-7010 PL/PS hardware & FreeRTOS design.'}
                      </p>
                    </div>

                    <div className="pt-2.5 border-t border-slate-100 space-y-2.5">
                      <div className="flex items-center justify-between text-[11.5px] text-slate-500 tabular-nums">
                        <span>
                          {project.plCount ?? 0} PL · {project.psCount ?? 0} PS · {project.netCount ?? 0} nets
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Clock16Regular />
                          {formatRelativeTime(project.lastBuildAt ?? project.updatedAt)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <Button
                          appearance="primary"
                          size="small"
                          icon={<FolderOpen20Regular />}
                          onClick={() => navigate(`/projects/${project.id}`)}
                          style={{ backgroundColor: '#CFB904', color: '#1F1B06', borderColor: '#B8A304' }}
                        >
                          Open Studio
                        </Button>
                        <div className="flex items-center gap-1">
                          <Button
                            appearance="subtle"
                            size="small"
                            icon={<Copy20Regular />}
                            title="Duplicate Project"
                            onClick={() => void handleDuplicate(project.id)}
                          >
                            Duplicate
                          </Button>
                          <Button
                            appearance="subtle"
                            size="small"
                            icon={<Delete20Regular />}
                            title="Delete Project"
                            onClick={() => void handleDelete(project.id)}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* New Project Modal */}
      <Dialog open={isNewOpen} onOpenChange={(_, data) => setIsNewOpen(data.open)}>
        <DialogSurface style={{ maxWidth: 480 }}>
          <DialogBody>
            <DialogTitle>New EBAZ4205 Project</DialogTitle>
            <DialogContent className="space-y-4 pt-2">
              {errorMsg && (
                <div className="text-[12px] text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2">
                  {errorMsg}
                </div>
              )}

              <Field label="Project Name" required>
                <Input
                  placeholder="e.g. sdr_ddc_receiver"
                  value={newName}
                  onChange={(_, d) => setNewName(d.value)}
                />
              </Field>

              <Field label="Hardware / Firmware Template">
                <Dropdown
                  value={
                    newTemplate === 'empty'
                      ? 'Empty EBAZ4205 (PL_XTAL N18 + GPIO W13)'
                      : PRESET_PROJECTS.find((p) => p.key === newTemplate)?.title ||
                        '01. ADC + FIR + AXI DMA + NEON FFT'
                  }
                  selectedOptions={[newTemplate]}
                  onOptionSelect={(_, d) => {
                    if (d.optionValue) {
                      setNewTemplate(d.optionValue);
                    }
                  }}
                >
                  <Option value="empty">Empty EBAZ4205 (PL_XTAL N18 + GPIO W13)</Option>
                  {PRESET_PROJECTS.map((preset) => (
                    <Option key={preset.key} value={preset.key}>
                      {preset.title}
                    </Option>
                  ))}
                </Dropdown>
              </Field>

              <Field label="Description">
                <Textarea
                  placeholder="Describe PL accelerators, pin headers, and FreeRTOS tasks..."
                  value={newDesc}
                  onChange={(_, d) => setNewDesc(d.value)}
                  rows={2}
                />
              </Field>

              <div className="grid grid-cols-2 gap-3">
                <Field label="Target SSH Host">
                  <Input value={newSshHost} onChange={(_, d) => setNewSshHost(d.value)} />
                </Field>
                <Field label="Target UART Port">
                  <Input value={newUartPort} onChange={(_, d) => setNewUartPort(d.value)} />
                </Field>
              </div>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setIsNewOpen(false)}>
                Cancel
              </Button>
              <Button
                appearance="primary"
                disabled={creating}
                onClick={() => void handleCreate()}
              >
                {creating ? 'Creating...' : 'Create Project'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </StudioShell>
  );
}
