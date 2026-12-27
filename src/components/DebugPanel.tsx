import { useEffect, useState } from 'react';
import { Spinner } from '@fluentui/react-components';
import {
  ArrowClockwise16Regular,
  Bug16Regular,
  CheckmarkCircle16Filled,
  DismissCircle16Filled,
  Next16Regular,
  Pause16Regular,
  Play16Regular,
  Pulse20Regular,
  Warning16Filled,
} from '@fluentui/react-icons';
import { api } from '../api/client';
import type {
  DebugBlockHealth,
  DebugControlAction,
  DebugDiagnoseResponse,
  DebugProbeResponse,
  DebugSymbolsResponse,
  IlaCaptureResponse,
  IlaInfoResponse,
  ProjectRecord,
  SchematicNode,
} from '../shared/types';

type DebugSubView = 'doctor' | 'probe' | 'blocks' | 'ila';

interface DebugPanelProps {
  project: ProjectRecord;
  nodes: SchematicNode[];
  lastProbe: DebugProbeResponse | null;
  probeLoading: boolean;
  onRequestProbe: (opts: { nodeId?: string; address?: string }) => void;
  onDiagnoseUpdate: (blockHealth: Record<string, DebugBlockHealth>, haltedNodeId: string | null) => void;
  onBreakpointsChange: (breakpointNodeIds: string[]) => void;
  onSendSamplesToScope: (label: string, samples: number[]) => void;
  onSendIlaToScope: (capture: IlaCaptureResponse) => void;
  onOpenCodeForNode?: (nodeId: string) => void;
  focusViewSignal?: { view: DebugSubView; seq: number } | null;
}

export default function DebugPanel({
  project,
  nodes,
  lastProbe,
  probeLoading,
  onRequestProbe,
  onDiagnoseUpdate,
  onBreakpointsChange,
  onSendSamplesToScope,
  onSendIlaToScope,
  onOpenCodeForNode,
  focusViewSignal,
}: DebugPanelProps) {
  const [subView, setSubView] = useState<DebugSubView>('doctor');
  const [diag, setDiag] = useState<DebugDiagnoseResponse | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [cpuState, setCpuState] = useState<'running' | 'halted' | 'fault' | 'disconnected'>('disconnected');
  const [symbolsData, setSymbolsData] = useState<DebugSymbolsResponse | null>(null);
  const [breakpoints, setBreakpoints] = useState<string[]>([]);
  const [ctrlLoading, setCtrlLoading] = useState(false);
  const [ctrlMessage, setCtrlMessage] = useState<string | null>(null);
  const [ilaInfo, setIlaInfo] = useState<IlaInfoResponse | null>(null);
  const [ilaCapture, setIlaCapture] = useState<IlaCaptureResponse | null>(null);
  const [ilaLoading, setIlaLoading] = useState(false);
  const [trigProbe, setTrigProbe] = useState('');
  const [trigOp, setTrigOp] = useState('eq');
  const [trigVal, setTrigVal] = useState('1');
  const [manualAddr, setManualAddr] = useState('0x40400000');
  const [showTrace, setShowTrace] = useState(false);
  const [traceLines, setTraceLines] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (focusViewSignal) {
      setSubView(focusViewSignal.view);
    }
  }, [focusViewSignal]);

  const loadSymbols = async () => {
    try {
      const res = await api.debugSymbols(project.id);
      setSymbolsData(res);
      setBreakpoints(res.breakpoints || []);
      const bpNodeIds = res.symbols
        .filter((s) => res.breakpoints.includes(s.symbolName))
        .map((s) => s.nodeId);
      onBreakpointsChange(Array.from(new Set(bpNodeIds)));
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const loadIlaInfo = async () => {
    try {
      const res = await api.debugIlaInfo(project.id);
      setIlaInfo(res);
      if (!trigProbe && res.probes.length > 0) {
        setTrigProbe(res.probes[0].name);
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  useEffect(() => {
    setDiag(null);
    setIlaCapture(null);
    setCtrlMessage(null);
    setErrorMsg(null);
    void loadSymbols();
    void loadIlaInfo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  const handleDiagnose = async () => {
    setDiagLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.debugDiagnose(project.id);
      setDiag(res);
      setCpuState(res.cpuState);
      setTraceLines(res.traceLog || []);
      onDiagnoseUpdate(res.blockHealth || {}, res.cpuState === 'fault' || res.cpuState === 'halted' ? res.location?.matchedNodeId || null : null);
      if (!res.ok && res.error) setErrorMsg(res.error);
      setSubView('doctor');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setDiagLoading(false);
    }
  };

  const handleControl = async (action: DebugControlAction, symbol?: string, nextBps?: string[]) => {
    setCtrlLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.debugControl(project.id, { action, symbol, breakpoints: nextBps });
      setCpuState(res.cpuState);
      setBreakpoints(res.breakpoints || []);
      setCtrlMessage(res.message);
      setTraceLines(res.traceLog || []);
      if (symbolsData) {
        const bpNodeIds = symbolsData.symbols
          .filter((s) => res.breakpoints.includes(s.symbolName))
          .map((s) => s.nodeId);
        onBreakpointsChange(Array.from(new Set(bpNodeIds)));
      }
      if (res.cpuState === 'halted') {
        onDiagnoseUpdate(diag?.blockHealth || {}, res.location?.matchedNodeId || null);
      } else if (res.cpuState === 'running') {
        onDiagnoseUpdate(diag?.blockHealth || {}, null);
      }
      if (!res.ok && res.error) setErrorMsg(res.error);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setCtrlLoading(false);
    }
  };

  const toggleBreakpoint = (symbolName: string) => {
    const exists = breakpoints.includes(symbolName);
    const next = exists
      ? breakpoints.filter((b) => b !== symbolName)
      : [...breakpoints, symbolName].slice(-4);
    void handleControl('set_breakpoints', undefined, next);
  };

  const handleIlaCapture = async () => {
    setIlaLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.debugIlaCapture(project.id, {
        triggerProbe: trigProbe,
        operator: trigOp,
        triggerValue: trigVal,
      });
      setIlaCapture(res);
      setTraceLines(res.traceLog || []);
      if (res.ok && res.signals.length > 0) {
        onSendIlaToScope(res);
      } else if (res.error) {
        setErrorMsg(res.error);
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setIlaLoading(false);
    }
  };

  const stateColor =
    cpuState === 'running'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
      : cpuState === 'halted'
      ? 'bg-amber-50 text-amber-800 border-amber-200'
      : cpuState === 'fault'
      ? 'bg-red-50 text-red-800 border-red-200'
      : 'bg-slate-100 text-slate-600 border-slate-200';

  const activeTrace = traceLines.length > 0 ? traceLines : lastProbe?.traceLog || [];

  return (
    <div className="flex flex-col h-full min-h-0 bg-white text-[11.5px]">
      {/* Compact Debug Toolbar */}
      <div className="shrink-0 px-2.5 py-1.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => void handleDiagnose()}
            disabled={diagLoading || ctrlLoading}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#1F1B06] hover:bg-[#332D0D] text-[#FAF5D4] font-semibold text-[11px] transition-colors disabled:opacity-60"
          >
            {diagLoading ? <Spinner size="extra-tiny" /> : <Bug16Regular className="w-3.5 h-3.5" />}
            <span>Diagnose Now</span>
          </button>

          <div className="inline-flex items-center rounded border border-slate-200 bg-white overflow-hidden divide-x divide-slate-200">
            <button
              type="button"
              onClick={() => void handleControl('pause')}
              disabled={ctrlLoading}
              title="Pause ARM Cortex-A9 #0"
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-50"
            >
              <Pause16Regular className="w-3.5 h-3.5" />
              <span>Pause</span>
            </button>
            <button
              type="button"
              onClick={() => void handleControl('continue')}
              disabled={ctrlLoading}
              title="Continue execution"
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-50"
            >
              <Play16Regular className="w-3.5 h-3.5" />
              <span>Continue</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const nextSym = symbolsData?.symbols.find((s) => s.kind === 'step' || s.kind === 'task')?.symbolName;
                void handleControl('step_block', nextSym);
              }}
              disabled={ctrlLoading}
              title="Step to next schematic block function"
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-50"
            >
              <Next16Regular className="w-3.5 h-3.5" />
              <span>Step Block</span>
            </button>
            <button
              type="button"
              onClick={() => void handleControl('reset_run')}
              disabled={ctrlLoading}
              title="Reset processor & re-run ELF"
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-50"
            >
              <ArrowClockwise16Regular className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          </div>

          <span className={`px-2 py-0.5 rounded border font-mono text-[10.5px] font-semibold uppercase ${stateColor}`}>
            CPU: {cpuState}
          </span>
          <span className="text-[10.5px] font-mono text-slate-500">
            {project.toolchainMode === 'mock' ? 'MOCK' : 'JTAG'}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {(['doctor', 'probe', 'blocks', 'ila'] as DebugSubView[]).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setSubView(tab)}
              className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors ${
                subView === tab
                  ? 'bg-[#FAF5D4] text-[#1F1B06] border-[#CFB904] font-semibold'
                  : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900'
              }`}
            >
              {tab === 'doctor'
                ? 'Fault Doctor'
                : tab === 'probe'
                ? 'Live Probe'
                : tab === 'blocks'
                ? `Breakpoints (${breakpoints.length}/4)`
                : `PL ILA${ilaInfo?.hasLtx ? ' ●' : ''}`}
            </button>
          ))}
        </div>
      </div>

      {/* Inline error / status notice */}
      {errorMsg && (
        <div className="shrink-0 px-3 py-1 bg-red-50 border-b border-red-200 text-red-800 text-[11px] flex items-center justify-between gap-2">
          <span className="truncate">{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} className="text-red-600 font-bold">
            ×
          </button>
        </div>
      )}
      {ctrlMessage && !errorMsg && (
        <div className="shrink-0 px-3 py-1 bg-slate-50 border-b border-slate-200 text-slate-600 text-[11px]">
          {ctrlMessage}
        </div>
      )}

      {/* Content Area */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2.5">
        {subView === 'doctor' && (
          <>
            {!diag ? (
              <div className="border border-dashed border-slate-300 rounded-md p-4 text-center text-slate-500">
                Klik <span className="font-semibold text-slate-800">Diagnose Now</span> untuk membaca status ARM Cortex-A9,
                Flight Recorder (tanpa butuh UART), register <span className="font-mono">AXI_DMA</span> / <span className="font-mono">UART1</span> / <span className="font-mono">ENET0</span>, dan buffer CMA lewat JTAG.
              </div>
            ) : (
              <>
                <div
                  className={`rounded-md border p-2.5 ${
                    diag.diagnosisSeverity === 'error'
                      ? 'bg-red-50 border-red-200 text-red-950'
                      : diag.diagnosisSeverity === 'warn'
                      ? 'bg-amber-50 border-amber-200 text-amber-950'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-950'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-[12px]">
                      {diag.diagnosisSeverity === 'error' ? (
                        <DismissCircle16Filled className="text-red-600 shrink-0" />
                      ) : diag.diagnosisSeverity === 'warn' ? (
                        <Warning16Filled className="text-amber-600 shrink-0" />
                      ) : (
                        <CheckmarkCircle16Filled className="text-emerald-600 shrink-0" />
                      )}
                      <span>{diag.diagnosisTitle}</span>
                    </div>
                    {diag.location?.matchedNodeId && onOpenCodeForNode && (
                      <button
                        type="button"
                        onClick={() => onOpenCodeForNode(diag.location!.matchedNodeId!)}
                        className="px-2 py-0.5 rounded bg-white border border-slate-300 text-[10.5px] font-medium text-slate-800 hover:bg-slate-100 shrink-0"
                      >
                        View C Line
                      </button>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] leading-snug opacity-90">{diag.diagnosisSummary}</p>
                  {diag.recommendations.length > 0 && (
                    <ul className="mt-1.5 list-disc list-inside text-[11px] space-y-0.5 opacity-90">
                      {diag.recommendations.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Flight Recorder Timeline */}
                <div className="border border-slate-200 rounded-md p-2">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <span className="font-semibold text-slate-800">
                      JTAG Flight Recorder (Bypass UART)
                    </span>
                    <span className="font-mono text-[10.5px] text-slate-500">
                      stage={diag.flightRecorder.stageLabel} · irq={diag.flightRecorder.irqCount} · loop={diag.flightRecorder.loopCount}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {diag.flightRecorder.breadcrumbs.map((b) => (
                      <span
                        key={b.code}
                        className={`px-1.5 py-0.5 rounded font-mono text-[10px] border ${
                          b.status === 'done'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : b.status === 'active'
                            ? 'bg-[#FAF5D4] text-[#494107] border-[#CFB904] font-semibold'
                            : b.status === 'err'
                            ? 'bg-red-50 text-red-800 border-red-300 font-semibold'
                            : 'bg-slate-50 text-slate-400 border-slate-200'
                        }`}
                      >
                        {b.label}
                      </span>
                    ))}
                  </div>
                  {diag.flightRecorder.logText && (
                    <pre className="mt-1.5 p-1.5 bg-slate-900 text-emerald-300 rounded font-mono text-[10.5px] max-h-24 overflow-y-auto whitespace-pre-wrap">
                      {diag.flightRecorder.logText}
                    </pre>
                  )}
                </div>

                {/* Decoded Registers */}
                {diag.decodedRegs.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {diag.decodedRegs.map((reg) => (
                      <div key={reg.name} className="border border-slate-200 rounded-md p-2 bg-slate-50/60">
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="font-semibold text-slate-800 text-[11px]">{reg.name}</span>
                          <span className="font-mono text-[10px] text-slate-500">{reg.rawHex}</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {reg.fields.map((f, idx) => (
                            <span
                              key={idx}
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                                f.tone === 'ok'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : f.tone === 'err'
                                  ? 'bg-red-50 text-red-800 border-red-200'
                                  : f.tone === 'warn'
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : 'bg-white text-slate-600 border-slate-200'
                              }`}
                            >
                              {f.label}: {f.value}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* CPU Registers & CMA Scope Shortcut */}
                <div className="flex items-center justify-between gap-2 flex-wrap border border-slate-200 rounded-md px-2.5 py-1.5 bg-slate-50">
                  <div className="font-mono text-[10.5px] text-slate-700 flex items-center gap-3 flex-wrap">
                    {Object.entries(diag.registers).map(([k, v]) => (
                      <span key={k}>
                        <span className="text-slate-400 uppercase">{k}=</span>
                        {v}
                      </span>
                    ))}
                  </div>
                  {diag.cmaSamples.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onSendSamplesToScope(`JTAG CMA @ ${diag.cmaBaseAddr}`, diag.cmaSamples)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-300 text-[11px] font-medium text-slate-800 hover:bg-[#FAF5D4]"
                    >
                      <Pulse20Regular className="w-3.5 h-3.5" />
                      <span>Plot CMA ({diag.cmaSamples.length} smp)</span>
                    </button>
                  )}
                </div>
              </>
            )}
          </>
        )}

        {subView === 'probe' && (
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="text"
                value={manualAddr}
                onChange={(e) => setManualAddr(e.target.value)}
                placeholder="0x40400000"
                className="font-mono text-[11px] px-2 py-1 border border-slate-300 rounded w-36 bg-white"
              />
              <button
                type="button"
                onClick={() => onRequestProbe({ address: manualAddr })}
                disabled={probeLoading}
                className="px-2.5 py-1 rounded bg-slate-900 text-white text-[11px] font-medium hover:bg-slate-800 disabled:opacity-60"
              >
                {probeLoading ? 'Reading...' : 'Read MMIO / DDR'}
              </button>
              <span className="text-[10.5px] text-slate-500">
                Atau aktifkan tool <span className="font-semibold text-emerald-700">Probe</span> di kanvas lalu klik blok mana pun.
              </span>
            </div>

            {lastProbe ? (
              <div className="border border-slate-200 rounded-md p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-slate-900">{lastProbe.label}</span>
                    <span className="ml-2 font-mono text-[10.5px] text-slate-500">@ {lastProbe.address}</span>
                  </div>
                  {lastProbe.cmaSamples && lastProbe.cmaSamples.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onSendSamplesToScope(`Probe ${lastProbe.label}`, lastProbe.cmaSamples!)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#FAF5D4] border border-[#CFB904] text-[10.5px] font-semibold text-[#1F1B06]"
                    >
                      <Pulse20Regular className="w-3.5 h-3.5" />
                      <span>Send to Waveform &amp; FFT</span>
                    </button>
                  )}
                </div>
                {lastProbe.decodedRegs.map((reg) => (
                  <div key={reg.name} className="bg-slate-50 rounded p-1.5 border border-slate-200">
                    <div className="font-mono text-[10.5px] font-semibold text-slate-800">
                      {reg.name} = {reg.rawHex}
                    </div>
                    <div className="flex flex-wrap gap-1 mt-1">
                      {reg.fields.map((f, i) => (
                        <span key={i} className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px]">
                          {f.label}: {f.value}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
                {lastProbe.rawWords.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 font-mono text-[10px]">
                    {lastProbe.rawWords.slice(0, 16).map((w) => (
                      <div key={w.address} className="px-1.5 py-0.5 bg-slate-50 border border-slate-200 rounded">
                        <span className="text-slate-400">{w.address.slice(2)}:</span> {w.hex}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="text-slate-500 text-[11px]">Belum ada hasil probe.</div>
            )}
          </div>
        )}

        {subView === 'blocks' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-600">
                Pasang hardware breakpoint berbasis blok skematik (maks 4 pada ARM Cortex-A9).
              </span>
              <button
                type="button"
                onClick={() => void handleControl('clear_breakpoints')}
                className="px-2 py-0.5 rounded border border-slate-300 bg-white text-[10.5px] text-slate-700 hover:bg-slate-50"
              >
                Clear All
              </button>
            </div>
            <div className="border border-slate-200 rounded-md divide-y divide-slate-100">
              {(symbolsData?.symbols || []).length === 0 ? (
                <div className="p-3 text-slate-500">
                  {symbolsData?.error || 'Belum ada simbol ELF. Jalankan Build (C/C++ SDK) terlebih dahulu.'}
                </div>
              ) : (
                symbolsData!.symbols.map((sym) => {
                  const active = breakpoints.includes(sym.symbolName);
                  return (
                    <div key={sym.symbolName} className="px-2.5 py-1.5 flex items-center justify-between gap-2 hover:bg-slate-50">
                      <div className="flex items-center gap-2 min-w-0">
                        <button
                          type="button"
                          onClick={() => toggleBreakpoint(sym.symbolName)}
                          className={`w-3.5 h-3.5 rounded-full border shrink-0 transition-colors ${
                            active ? 'bg-red-600 border-red-700' : 'bg-white border-slate-300 hover:border-red-400'
                          }`}
                          title={active ? 'Remove breakpoint' : 'Set block breakpoint'}
                        />
                        <span className="font-semibold text-slate-800 truncate">{sym.label}</span>
                        <span className="font-mono text-[10.5px] text-slate-500 truncate">{sym.symbolName}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono text-[10px] text-slate-400">{sym.addressHex}</span>
                        {onOpenCodeForNode && nodes.some((n) => n.id === sym.nodeId) && (
                          <button
                            type="button"
                            onClick={() => onOpenCodeForNode(sym.nodeId)}
                            className="text-[10px] text-blue-700 hover:underline"
                          >
                            Code
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {subView === 'ila' && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap border border-slate-200 rounded-md p-2 bg-slate-50">
              <div className="space-y-0.5">
                <div className="font-semibold text-slate-800">
                  Vivado Integrated Logic Analyzer (PL Real-Time)
                </div>
                <div className="text-[10.5px] text-slate-500 font-mono">
                  LTX: {ilaInfo?.hasLtx ? `${ilaInfo.ltxPath} (${ilaInfo.probes.length} probe)` : 'Belum ada (.ltx diekspor saat Rebuild dengan blok ila_probe)'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void loadIlaInfo()}
                className="px-2 py-0.5 rounded border border-slate-300 bg-white text-[10.5px] text-slate-700 hover:bg-slate-100"
              >
                Refresh .ltx
              </button>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <select
                value={trigProbe}
                onChange={(e) => setTrigProbe(e.target.value)}
                className="px-2 py-1 border border-slate-300 rounded bg-white font-mono text-[11px] min-w-[180px]"
              >
                {ilaInfo?.probes && ilaInfo.probes.length > 0 ? (
                  ilaInfo.probes.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name} ({p.width}b)
                    </option>
                  ))
                ) : (
                  <option value="">(auto / default probe)</option>
                )}
              </select>
              <select
                value={trigOp}
                onChange={(e) => setTrigOp(e.target.value)}
                className="px-2 py-1 border border-slate-300 rounded bg-white font-mono text-[11px]"
              >
                <option value="eq">==</option>
                <option value="neq">!=</option>
                <option value="gt">&gt;</option>
                <option value="gte">&gt;=</option>
                <option value="lt">&lt;</option>
                <option value="lte">&lt;=</option>
              </select>
              <input
                type="text"
                value={trigVal}
                onChange={(e) => setTrigVal(e.target.value)}
                className="px-2 py-1 border border-slate-300 rounded bg-white font-mono text-[11px] w-24"
                placeholder="1"
              />
              <button
                type="button"
                onClick={() => void handleIlaCapture()}
                disabled={ilaLoading}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-semibold text-[11px] disabled:opacity-60"
              >
                {ilaLoading ? <Spinner size="extra-tiny" /> : <Pulse20Regular className="w-3.5 h-3.5" />}
                <span>Capture ILA Waveform</span>
              </button>
            </div>

            {ilaCapture && ilaCapture.ok && (
              <div className="border border-emerald-200 bg-emerald-50 rounded-md p-2 text-[11px] text-emerald-950">
                Berhasil menangkap <strong>{ilaCapture.sampleCount}</strong> sampel ({ilaCapture.signals.length} sinyal, trigger @ index {ilaCapture.triggerIndex}) — sudah dikirim ke tab <strong>Waveform &amp; FFT</strong>.
              </div>
            )}
          </div>
        )}

        {/* Collapsible Raw XSCT/Vivado Trace Log */}
        {activeTrace.length > 0 && (
          <div className="border-t border-slate-200 pt-1.5">
            <button
              type="button"
              onClick={() => setShowTrace((s) => !s)}
              className="text-[10.5px] font-mono text-slate-500 hover:text-slate-900"
            >
              {showTrace ? '▾ Hide' : '▸ Show'} raw JTAG / ILA trace ({activeTrace.length} lines)
            </button>
            {showTrace && (
              <pre className="mt-1 p-2 bg-slate-900 text-slate-200 rounded font-mono text-[10px] max-h-36 overflow-y-auto whitespace-pre-wrap">
                {activeTrace.join('\n')}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
