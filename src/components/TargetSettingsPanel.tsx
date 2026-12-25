import { useEffect, useState } from 'react';
import { Button, Dropdown, Field, Input, Option, Switch } from '@fluentui/react-components';
import {
  ArrowClockwise16Regular,
  Checkmark16Regular,
  PlugConnected16Regular,
  Save16Regular,
} from '@fluentui/react-icons';
import { api } from '../api/client';
import type {
  BuildRunRecord,
  JtagProbeScanResponse,
  ProjectRecord,
  ToolchainStatusResponse,
  ToolchainVerifyResponse,
} from '../shared/types';

interface TargetSettingsPanelProps {
  project: ProjectRecord;
  builds: BuildRunRecord[];
  onSaveProject: (
    patch: Partial<
      Pick<
        ProjectRecord,
        'sshHost' | 'uartPort' | 'jtagServer' | 'clockFreqMhz' | 'toolchainMode' | 'description'
      >
    >
  ) => Promise<void>;
  onSelectBuildLogs: (logs: string) => void;
  inModal?: boolean;
}

export default function TargetSettingsPanel({
  project,
  builds,
  onSaveProject,
  onSelectBuildLogs,
  inModal = false,
}: TargetSettingsPanelProps) {
  const [jtagServer, setJtagServer] = useState(project.jtagServer || 'tcp:127.0.0.1:3121');
  const [uartPort, setUartPort] = useState(project.uartPort);
  const [sshHost, setSshHost] = useState(project.sshHost);
  const [clockFreqMhz, setClockFreqMhz] = useState(String(project.clockFreqMhz));
  const [toolchainMode, setToolchainMode] = useState<'mock' | 'real'>(project.toolchainMode);
  const [saved, setSaved] = useState(false);
  const [tcStatus, setTcStatus] = useState<ToolchainStatusResponse | null>(null);
  const [probing, setProbing] = useState(false);
  const [verifyResult, setVerifyResult] = useState<ToolchainVerifyResponse | null>(null);
  const [verifyingCli, setVerifyingCli] = useState(false);
  const [jtagScan, setJtagScan] = useState<JtagProbeScanResponse | null>(null);
  const [scanningJtag, setScanningJtag] = useState(false);

  useEffect(() => {
    setJtagServer(project.jtagServer || 'tcp:127.0.0.1:3121');
    setUartPort(project.uartPort);
    setSshHost(project.sshHost);
    setClockFreqMhz(String(project.clockFreqMhz));
    setToolchainMode(project.toolchainMode);
    setJtagScan(null);
    setSaved(false);
  }, [
    project.id,
    project.jtagServer,
    project.uartPort,
    project.sshHost,
    project.clockFreqMhz,
    project.toolchainMode,
  ]);

  const probeTools = async () => {
    setProbing(true);
    try {
      const res = await api.getToolchainStatus();
      setTcStatus(res);
    } catch {
      setTcStatus(null);
    } finally {
      setProbing(false);
    }
  };

  const handleVerifyCli = async () => {
    setVerifyingCli(true);
    try {
      const res = await api.verifyToolchain();
      setVerifyResult(res);
      setTcStatus(res.status);
    } catch (err) {
      setVerifyResult({
        ok: false,
        platform: tcStatus?.platform || 'unknown',
        verifiedAt: new Date().toISOString(),
        checks: [
          {
            id: 'err',
            label: 'Verification Request',
            status: 'fail',
            detail: (err as Error).message,
          },
        ],
        status: tcStatus as ToolchainStatusResponse,
      });
    } finally {
      setVerifyingCli(false);
    }
  };

  const handleScanJtag = async () => {
    setScanningJtag(true);
    try {
      const res = await api.scanJtagProbes(jtagServer);
      setJtagScan(res);
    } catch (err) {
      setJtagScan({
        ok: false,
        hwServerUrl: jtagServer,
        probes: [],
        rawOutput: '',
        error: (err as Error).message,
      });
    } finally {
      setScanningJtag(false);
    }
  };

  useEffect(() => {
    void probeTools();
  }, []);

  const handleSave = async () => {
    await onSaveProject({
      jtagServer,
      uartPort,
      sshHost,
      clockFreqMhz: Number(clockFreqMhz) || 50,
      toolchainMode,
    });
    setSaved(true);
    setTimeout(() => setSaved(false), 1600);
  };

  return (
    <div className={`${inModal ? 'p-5 space-y-5' : 'p-3.5 space-y-4'} bg-white text-[12px]`}>
      {!inModal && (
        <div className="border-b border-slate-100 pb-2">
          <div className="text-[13px] font-semibold text-slate-900">
            Target Board &amp; JTAG Debug Probe Configuration
          </div>
          <div className="text-[11.5px] text-slate-500">
            Configure Xilinx Debug Probe (hw_server JTAG), UART Serial hint, and CLI runner mode.
          </div>
        </div>
      )}

      <div className={`grid ${inModal ? 'grid-cols-1 sm:grid-cols-2 gap-4' : 'grid-cols-2 gap-3'}`}>
        <Field label="Target Board">
          <Input value="EBAZ4205 (XC7Z010-CLG400)" readOnly />
        </Field>
        <Field label="Operating System">
          <Input value="FreeRTOS v10.4.3 (ARM Cortex-A9)" readOnly />
        </Field>
        <Field label="Xilinx JTAG hw_server URL">
          <Input
            className="font-mono"
            placeholder="tcp:127.0.0.1:3121"
            value={jtagServer}
            onChange={(_, d) => setJtagServer(d.value)}
          />
        </Field>
        <Field label="UART Serial Console Port">
          <Input
            className="font-mono"
            placeholder="/dev/ttyUSB0 or COM3"
            value={uartPort}
            onChange={(_, d) => setUartPort(d.value)}
          />
        </Field>
        <Field label="PL XTAL Base Clock (MHz)">
          <Dropdown
            value={`${clockFreqMhz} MHz`}
            selectedOptions={[clockFreqMhz]}
            onOptionSelect={(_, d) => d.optionValue && setClockFreqMhz(d.optionValue)}
          >
            <Option value="50">50 MHz (Onboard N18)</Option>
            <Option value="100">100 MHz (PLL Derived)</Option>
            <Option value="125">125 MHz (ADC / GMII)</Option>
          </Dropdown>
        </Field>
        <Field label="Vivado / Vitis Execution Mode">
          <div className="pt-1 flex items-center gap-2">
            <Switch
              checked={toolchainMode === 'real'}
              onChange={(_, d) => setToolchainMode(d.checked ? 'real' : 'mock')}
              label={toolchainMode === 'real' ? 'Real Local CLI' : 'Mock Runner'}
            />
          </div>
        </Field>
        <Field label="Optional Linux SSH Host (Legacy)">
          <Input
            className="font-mono"
            value={sshHost}
            onChange={(_, d) => setSshHost(d.value)}
          />
        </Field>
      </div>

      <div className="flex items-center justify-between gap-2">
        <Button
          size="small"
          appearance="outline"
          icon={<PlugConnected16Regular />}
          disabled={scanningJtag}
          onClick={() => void handleScanJtag()}
        >
          {scanningJtag ? 'Scanning JTAG...' : 'Scan JTAG Probes'}
        </Button>

        <Button
          size="small"
          appearance="primary"
          icon={saved ? <Checkmark16Regular /> : <Save16Regular />}
          onClick={() => void handleSave()}
        >
          {saved ? 'Saved' : 'Save Target Settings'}
        </Button>
      </div>

      {jtagScan && (
        <div
          className={`p-2.5 rounded border text-[11px] font-mono space-y-1 ${
            jtagScan.ok
              ? 'bg-emerald-50/60 border-emerald-200 text-emerald-900'
              : 'bg-amber-50/70 border-amber-200 text-amber-900'
          }`}
        >
          <div className="font-semibold">
            {jtagScan.ok
              ? `JTAG Chain Detected (${jtagScan.hwServerUrl})`
              : `JTAG Probe Check (${jtagScan.hwServerUrl})`}
          </div>
          {jtagScan.error && <div className="text-red-700">{jtagScan.error}</div>}
          {jtagScan.probes.length > 0 ? (
            <div className="whitespace-pre-wrap text-[10.5px] leading-snug">
              {jtagScan.probes.join('\n')}
            </div>
          ) : jtagScan.rawOutput ? (
            <div className="whitespace-pre-wrap text-[10.5px] leading-snug">
              {jtagScan.rawOutput}
            </div>
          ) : null}
        </div>
      )}

      {/* Host PC Local Toolchain Detection */}
      <div className="pt-2 border-t border-slate-200 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[12px] font-semibold text-slate-900">
            Host PC Toolchain Detection ({tcStatus?.platform || '...'})
          </div>
          <div className="flex items-center gap-1">
            <Button
              size="small"
              appearance="subtle"
              disabled={verifyingCli}
              onClick={() => void handleVerifyCli()}
            >
              {verifyingCli ? 'Verifying...' : 'Verify Live CLI'}
            </Button>
            <Button
              size="small"
              appearance="subtle"
              icon={<ArrowClockwise16Regular />}
              disabled={probing}
              onClick={() => void probeTools()}
            >
              Rescan
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
          {tcStatus
            ? Object.values(tcStatus.tools).map((tool) => (
                <div
                  key={tool.name}
                  className="px-2 py-1.5 rounded border border-slate-200 bg-[#F8F9FB] flex items-center justify-between gap-2"
                  title={
                    tool.warning ||
                    tool.path ||
                    'Not detected in PATH or standard Xilinx directory'
                  }
                >
                  <span className="font-mono font-medium text-slate-800">{tool.name}</span>
                  <span
                    className={`font-mono text-[10px] px-1.5 py-0.5 rounded ${
                      tool.available
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-slate-100 text-slate-500 border border-slate-200'
                    }`}
                  >
                    {tool.available ? tool.version || 'Found' : 'Missing'}
                  </span>
                </div>
              ))
            : null}
        </div>

        {tcStatus?.warnings && tcStatus.warnings.length > 0 && (
          <div className="p-2 rounded border border-amber-200 bg-amber-50/70 text-[10.5px] text-amber-900 space-y-1">
            {tcStatus.warnings.map((w, i) => (
              <div key={i}>• {w}</div>
            ))}
          </div>
        )}

        {verifyResult && (
          <div
            className={`p-2 rounded border text-[10.5px] font-mono space-y-1 ${
              verifyResult.ok
                ? 'bg-emerald-50/60 border-emerald-200 text-emerald-900'
                : 'bg-red-50/70 border-red-200 text-red-900'
            }`}
          >
            <div className="font-semibold">
              Live CLI Verification ({verifyResult.ok ? 'PASSED' : 'ISSUES FOUND'})
            </div>
            {verifyResult.checks.map((c) => (
              <div key={c.id} className="leading-snug">
                [{c.status.toUpperCase()}] {c.label}: {c.detail}
              </div>
            ))}
          </div>
        )}

        <div className="text-[10.5px] text-slate-500 leading-snug">
          Real CLI mode invokes local <span className="font-mono">vivado</span>,{' '}
          <span className="font-mono">xsct</span>, and <span className="font-mono">hw_server</span>{' '}
          for JTAG Debug Probe programming using generated <span className="font-mono">program_pl_jtag.tcl</span>{' '}
          and <span className="font-mono">flash_jtag.tcl</span> in{' '}
          <span className="font-mono">{tcStatus?.artifactsDir || `data/artifacts/${project.id}`}</span>.
        </div>
      </div>

      {/* Build History */}
      <div className="pt-2 border-t border-slate-200 space-y-2">
        <div className="text-[12px] font-semibold text-slate-900">
          Recent Build &amp; Flash Runs ({builds.length})
        </div>
        <div className={`divide-y divide-slate-100 ${inModal ? 'max-h-[260px]' : 'max-h-[220px]'} overflow-y-auto border border-slate-200 rounded`}>
          {builds.length === 0 ? (
            <div className="p-3 text-slate-500">No builds executed yet.</div>
          ) : (
            builds.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => onSelectBuildLogs(b.logsText)}
                className="w-full text-left px-3 py-2 hover:bg-slate-50 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="font-mono font-medium text-slate-900 truncate">
                    #{b.id} · {b.stage}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">
                    {b.artifactPath || 'Pending artifact'}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div
                    className={`text-[11px] font-medium ${
                      b.status === 'success'
                        ? 'text-emerald-700'
                        : b.status === 'failed'
                        ? 'text-red-600'
                        : 'text-[#645905]'
                    }`}
                  >
                    {b.status}
                  </div>
                  <div className="text-[10.5px] font-mono text-slate-400 tabular-nums">
                    {b.durationMs ? `${(b.durationMs / 1000).toFixed(1)}s` : '—'}
                  </div>
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
