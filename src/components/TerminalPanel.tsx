import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Spinner } from '@fluentui/react-components';
import {
  ArrowDownload16Regular,
  Bug16Regular,
  CheckmarkCircle16Filled,
  ChevronDown16Regular,
  ChevronRight12Regular,
  ChevronUp16Regular,
  Circle16Regular,
  Code16Regular,
  Delete16Regular,
  DismissCircle16Filled,
  Play16Regular,
  PlugConnected16Regular,
  Pulse20Regular,
  Stop16Regular,
  Warning16Filled,
} from '@fluentui/react-icons';
import type {
  BuildCacheStatus,
  BuildRunRecord,
  DebugBlockHealth,
  DebugProbeResponse,
  IlaCaptureResponse,
  ProjectRecord,
  SchematicNode,
} from '../shared/types';
import DebugPanel from './DebugPanel';
import SerialClientView from './SerialClientView';

export type TerminalTab = 'output' | 'build' | 'serial' | 'debug' | 'axi' | 'telemetry';

interface TerminalPanelProps {
  activeTab: TerminalTab;
  onChangeTab: (tab: TerminalTab) => void;
  logs: string[];
  outputNotes: string[];
  isRunning: boolean;
  builds?: BuildRunRecord[];
  activeBuildStage?: 'vivado' | 'vitis' | 'jtag_pl' | 'jtag_all' | null;
  cacheStatus?: BuildCacheStatus | null;
  nodes: SchematicNode[];
  project: ProjectRecord;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSerialConnectionChange?: (connected: boolean, label: string) => void;
  lastProbe?: DebugProbeResponse | null;
  probeLoading?: boolean;
  onRequestProbe?: (opts: { nodeId?: string; address?: string }) => void;
  onDiagnoseUpdate?: (blockHealth: Record<string, DebugBlockHealth>, haltedNodeId: string | null) => void;
  onBreakpointsChange?: (breakpointNodeIds: string[]) => void;
  onOpenCodeForNode?: (nodeId: string) => void;
  debugFocusSignal?: { view: 'doctor' | 'probe' | 'blocks' | 'ila'; seq: number } | null;
}

type PipelineStageStatus = 'idle' | 'running' | 'success' | 'failed' | 'stale';

interface PipelineStageView {
  key: 'synth' | 'pnr' | 'bit' | 'sdk';
  label: string;
  shortLabel: string;
  status: PipelineStageStatus;
  detail: string;
  tooltip?: string;
  cached?: boolean;
}

function formatShortDuration(ms: number | null | undefined): string | null {
  if (!ms || ms <= 0) return null;
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${Math.max(1, sec)}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${min}m ${rem}s` : `${min}m`;
}

function extractWnsFromLog(text: string): string | null {
  const tableMatch = text.match(/WNS\(ns\)[^\n]*\n[\s-]+\n\s*([+-]?\d+\.\d+)/i);
  if (tableMatch) {
    const val = parseFloat(tableMatch[1]);
    return `${val >= 0 ? '+' : ''}${val.toFixed(3)}ns`;
  }
  const inlineMatch = text.match(/\bWNS\s*[:=]\s*([+-]?\d+\.\d+)\s*ns?/i);
  if (inlineMatch) {
    const val = parseFloat(inlineMatch[1]);
    return `${val >= 0 ? '+' : ''}${val.toFixed(3)}ns`;
  }
  return null;
}

function pickLatestBuild(
  builds: BuildRunRecord[],
  stage: BuildRunRecord['stage']
): BuildRunRecord | undefined {
  let best: BuildRunRecord | undefined;
  for (const b of builds) {
    if (b.stage !== stage) continue;
    if (!best || b.id > best.id) best = b;
  }
  return best;
}

function deriveBuildPipeline(
  builds: BuildRunRecord[],
  activeBuildStage: TerminalPanelProps['activeBuildStage'],
  liveLogs: string[],
  cacheStatus: BuildCacheStatus | null | undefined
): {
  stages: PipelineStageView[];
  hwBuildId: number | null;
  sdkBuildId: number | null;
  cacheModeLabel: string | null;
  statusSummary: { label: string; tone: 'ok' | 'stale' | 'idle'; tooltip: string } | null;
} {
  const latestVivado = pickLatestBuild(builds, 'vivado_bitstream');
  const latestVitis = pickLatestBuild(builds, 'vitis_elf');
  const liveText = liveLogs.join('\n');

  const vivadoText = activeBuildStage === 'vivado' ? liveText : latestVivado?.logsText || '';
  const vitisText = activeBuildStage === 'vitis' ? liveText : latestVitis?.logsText || '';

  const hwCached = /\[CACHE\] Hardware inputs unchanged|\(cached\)/i.test(vivadoText);
  const hwIncremental = /\[CACHE\] Incremental mode/i.test(vivadoText);
  const hwFull = /\[CACHE\] Full build mode/i.test(vivadoText);
  const hwWns = extractWnsFromLog(vivadoText);
  const hwDur = formatShortDuration(latestVivado?.durationMs);

  const reachedBit =
    /write_bitstream|write_hw_platform|\[POSTFLIGHT\][^\n]*\.bit|Generating bitstream/i.test(
      vivadoText
    );
  const reachedPnr =
    /impl_1|opt_design|place_design|route_design|phys_opt_design|Place & Route/i.test(vivadoText);
  const reachedSynth = /synth_1|Running synth_design|launch_runs synth_1|Synthesis/i.test(vivadoText);

  let synthStatus: PipelineStageStatus = 'idle';
  let pnrStatus: PipelineStageStatus = 'idle';
  let bitStatus: PipelineStageStatus = 'idle';
  let synthDetail = '';
  let pnrDetail = '';
  let bitDetail = '';

  if (activeBuildStage === 'vivado' || latestVivado?.status === 'running') {
    if (hwCached) {
      synthStatus = 'success';
      pnrStatus = 'success';
      bitStatus = 'running';
      synthDetail = 'Cached';
      pnrDetail = 'Cached';
      bitDetail = 'Reusing...';
    } else if (reachedBit) {
      synthStatus = 'success';
      pnrStatus = 'success';
      bitStatus = 'running';
      synthDetail = 'Done';
      pnrDetail = 'Done';
      bitDetail = 'Writing .bit/.xsa';
    } else if (reachedPnr) {
      synthStatus = 'success';
      pnrStatus = 'running';
      synthDetail = 'Done';
      pnrDetail = hwIncremental ? 'Incr. P&R...' : 'Routing...';
    } else {
      synthStatus = 'running';
      synthDetail = reachedSynth ? 'Synthesizing...' : 'Preparing BD...';
    }
  } else if (latestVivado?.status === 'success') {
    synthStatus = 'success';
    pnrStatus = 'success';
    bitStatus = 'success';
    synthDetail = hwCached ? 'Cached' : hwIncremental ? 'Reused' : 'Done';
    pnrDetail = hwCached ? 'Cached' : hwIncremental ? 'Incr. done' : 'Done';
    bitDetail = hwWns ? `WNS ${hwWns}` : hwDur || (hwCached ? 'Cached' : 'Done');
  } else if (latestVivado?.status === 'failed') {
    if (reachedBit) {
      synthStatus = 'success';
      pnrStatus = 'success';
      bitStatus = 'failed';
      synthDetail = 'Done';
      pnrDetail = 'Done';
      bitDetail = 'Failed';
    } else if (reachedPnr) {
      synthStatus = 'success';
      pnrStatus = 'failed';
      synthDetail = 'Done';
      pnrDetail = 'Failed';
    } else {
      synthStatus = 'failed';
      synthDetail = 'Failed';
    }
  }

  const bspCached = /\[BSP\] Reusing up-to-date FreeRTOS BSP/i.test(vitisText);
  const hasBootBin =
    /BOOT\.BIN: present|Bootimage generated successfully|build\/BOOT\.BIN/i.test(vitisText);
  const sdkDur = formatShortDuration(latestVitis?.durationMs);

  let sdkStatus: PipelineStageStatus = 'idle';
  let sdkDetail = '';
  if (activeBuildStage === 'vitis' || latestVitis?.status === 'running') {
    sdkStatus = 'running';
    sdkDetail = bspCached ? 'BSP cached...' : 'Building...';
  } else if (latestVitis?.status === 'success') {
    sdkStatus = 'success';
    const outLabel = hasBootBin ? 'ELF + BOOT' : 'ELF';
    sdkDetail = bspCached ? `${outLabel} · cached` : sdkDur ? `${outLabel} · ${sdkDur}` : outLabel;
  } else if (latestVitis?.status === 'failed') {
    sdkStatus = 'failed';
    sdkDetail = 'Failed';
  }

  const hwIsRunning = activeBuildStage === 'vivado' || latestVivado?.status === 'running';
  const sdkIsRunning = activeBuildStage === 'vitis' || latestVitis?.status === 'running';
  let synthTooltip: string | undefined;
  let pnrTooltip: string | undefined;
  let bitTooltip: string | undefined;
  let sdkTooltip: string | undefined;

  if (!hwIsRunning && cacheStatus && latestVivado?.status !== 'failed') {
    if (cacheStatus.plan === 'full' && (synthStatus === 'success' || cacheStatus.hasBit)) {
      synthStatus = 'stale';
      pnrStatus = 'stale';
      bitStatus = 'stale';
      synthDetail = 'Stale';
      pnrDetail = 'Stale';
      bitDetail = 'Full';
      synthTooltip = cacheStatus.reason;
      pnrTooltip = cacheStatus.reason;
      bitTooltip = cacheStatus.reason;
    } else if (cacheStatus.plan === 'synth_impl' && (synthStatus === 'success' || cacheStatus.hasBit)) {
      synthStatus = 'stale';
      pnrStatus = 'stale';
      bitStatus = 'stale';
      synthDetail = 'RTL changed';
      pnrDetail = 'Stale';
      bitDetail = 'Stale';
      synthTooltip = cacheStatus.reason;
      pnrTooltip = cacheStatus.reason;
      bitTooltip = cacheStatus.reason;
    } else if (cacheStatus.plan === 'impl_only' && (pnrStatus === 'success' || cacheStatus.hasBit)) {
      if (synthStatus === 'success') synthDetail = 'Reused';
      pnrStatus = 'stale';
      bitStatus = 'stale';
      pnrDetail = 'XDC changed';
      bitDetail = 'Stale';
      synthTooltip = 'Synthesis checkpoint can be reused.';
      pnrTooltip = cacheStatus.reason;
      bitTooltip = cacheStatus.reason;
    }
  }

  if (!sdkIsRunning && cacheStatus?.sdkStale && (sdkStatus === 'success' || cacheStatus.hasElf)) {
    sdkStatus = 'stale';
    sdkDetail = 'Stale';
    sdkTooltip = cacheStatus.sdkReason;
  }

  let statusSummary: { label: string; tone: 'ok' | 'stale' | 'idle'; tooltip: string } | null = null;
  if (!hwIsRunning && !sdkIsRunning && cacheStatus) {
    if (cacheStatus.plan === 'full') {
      statusSummary = {
        label: 'Outdated · Full rebuild',
        tone: 'stale',
        tooltip: cacheStatus.reason,
      };
    } else if (cacheStatus.plan === 'synth_impl') {
      statusSummary = {
        label: 'Outdated · Synth + P&R',
        tone: 'stale',
        tooltip: cacheStatus.reason,
      };
    } else if (cacheStatus.plan === 'impl_only') {
      statusSummary = {
        label: 'Outdated · P&R only',
        tone: 'stale',
        tooltip: cacheStatus.reason,
      };
    } else if (cacheStatus.sdkStale) {
      statusSummary = {
        label: 'SDK outdated',
        tone: 'stale',
        tooltip: cacheStatus.sdkReason,
      };
    } else if (cacheStatus.plan === 'cached') {
      statusSummary = {
        label: 'Up to date (cached)',
        tone: 'ok',
        tooltip: cacheStatus.reason,
      };
    }
  }

  const cacheModeLabel = hwCached
    ? 'HW: Cached'
    : hwIncremental
    ? 'HW: Incremental'
    : hwFull
    ? 'HW: Full'
    : null;

  return {
    stages: [
      {
        key: 'synth',
        label: 'Synthesis',
        shortLabel: 'Synth',
        status: synthStatus,
        detail: synthDetail,
        tooltip: synthTooltip,
        cached: hwCached && synthStatus === 'success',
      },
      {
        key: 'pnr',
        label: 'Place & Route',
        shortLabel: 'P&R',
        status: pnrStatus,
        detail: pnrDetail,
        tooltip: pnrTooltip,
        cached: (hwCached || hwIncremental) && pnrStatus === 'success',
      },
      {
        key: 'bit',
        label: 'Bitstream & XSA',
        shortLabel: 'Bit',
        status: bitStatus,
        detail: bitDetail,
        tooltip: bitTooltip,
        cached: hwCached && bitStatus === 'success',
      },
      {
        key: 'sdk',
        label: 'SDK & BOOT.BIN',
        shortLabel: 'SDK',
        status: sdkStatus,
        detail: sdkDetail,
        tooltip: sdkTooltip,
        cached: bspCached && sdkStatus === 'success',
      },
    ],
    hwBuildId: latestVivado?.id ?? null,
    sdkBuildId: latestVitis?.id ?? null,
    cacheModeLabel,
    statusSummary,
  };
}

const MAX_SCOPE_SAMPLES = 256;

// Real Hann-windowed DFT magnitude spectrum (dBFS relative to peak full-scale in buffer)
function computeSpectrumDb(samples: number[]): number[] {
  const N = samples.length;
  const half = Math.floor(N / 2);
  if (half < 2) return [];
  const mean = samples.reduce((a, b) => a + b, 0) / N;
  let maxAbs = 0;
  for (let i = 0; i < N; i++) {
    const a = Math.abs(samples[i] - mean);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = maxAbs > 0 ? maxAbs : 1;

  const mags: number[] = [];
  for (let k = 0; k < half; k++) {
    let re = 0;
    let im = 0;
    const step = (2 * Math.PI * k) / N;
    for (let n = 0; n < N; n++) {
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * n) / (N - 1)));
      const x = ((samples[n] - mean) / scale) * w;
      re += x * Math.cos(step * n);
      im -= x * Math.sin(step * n);
    }
    const amp = Math.sqrt(re * re + im * im) / (N / 2);
    const db = 20 * Math.log10(Math.max(1e-4, amp));
    mags.push(Math.max(-80, Math.min(0, db)));
  }
  return mags;
}

function getLogLineClassName(line: string): string {
  const upper = line.toUpperCase();

  // Warning checks (run before generic [STDERR] so Vivado/XSCT warnings stay amber)
  if (
    upper.includes('[WARN]') ||
    upper.startsWith('WARNING:') ||
    upper.includes('] WARNING:') ||
    upper.startsWith('CRITICAL WARNING:') ||
    upper.includes('] CRITICAL WARNING:')
  ) {
    return 'text-amber-700 font-medium';
  }

  // Informational stderr (e.g. ar: creating libxil.a) should not look like a failure
  const isBenignStderr =
    upper.includes('[STDERR]') &&
    upper.includes(': CREATING ') &&
    !upper.includes('ERROR');

  const isRouterFailedNetsSummary = upper.includes('FAILED NETS');

  // Errors (red)
  if (
    upper.includes('[ERROR]') ||
    upper.includes('ERROR:') ||
    upper.includes('FATAL') ||
    (upper.includes(' FAILED') && !isRouterFailedNetsSummary) ||
    upper.includes('UNDEFINED REFERENCE') ||
    upper.includes('UNDEFINED SYMBOL') ||
    upper.includes('INVALID COMMAND NAME') ||
    upper.includes('SYNTAX ERROR') ||
    upper.includes('COLLECT2.EXE: ERROR') ||
    (upper.includes('[STDERR]') && !isBenignStderr)
  ) {
    return 'text-red-600 font-medium';
  }

  // Success (green)
  if (
    upper.includes('[OK]') ||
    upper.includes('COMPLETED SUCCESSFULLY') ||
    upper.includes('GENERATED SUCCESSFULLY') ||
    upper.includes('EXPORTED SUCCESSFULLY') ||
    upper.includes('GENERATED CLEANLY') ||
    upper.includes('SUCCEEDED') ||
    upper.includes('ALL CONSTRAINTS MET') ||
    (upper.includes('0 ERRORS ENCOUNTERED') && !upper.includes('ERROR:'))
  ) {
    return 'text-emerald-700 font-semibold';
  }

  // Info / lifecycle / tool commands (blue)
  if (
    upper.includes('[INFO]') ||
    upper.startsWith('INFO:') ||
    upper.includes('[PREFLIGHT]') ||
    upper.includes('[POSTFLIGHT]') ||
    upper.includes('[TRACE]') ||
    upper.includes('[CACHE]') ||
    upper.includes('[BSP]') ||
    upper.includes('[EXEC]') ||
    upper.includes('[JTAG]') ||
    upper.includes('[CC]') ||
    upper.includes('[LD]')
  ) {
    return 'text-blue-700';
  }

  // Default plain log (gray)
  return 'text-slate-600';
}

export default function TerminalPanel({
  activeTab,
  onChangeTab,
  logs,
  outputNotes,
  isRunning,
  builds = [],
  activeBuildStage = null,
  cacheStatus = null,
  nodes,
  project,
  collapsed,
  onToggleCollapse,
  onSerialConnectionChange,
  lastProbe = null,
  probeLoading = false,
  onRequestProbe,
  onDiagnoseUpdate,
  onBreakpointsChange,
  onOpenCodeForNode,
  debugFocusSignal = null,
}: TerminalPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [scopePaused, setScopePaused] = useState(false);
  const [extScopeLabel, setExtScopeLabel] = useState<string | null>(null);
  const [extIlaCapture, setExtIlaCapture] = useState<IlaCaptureResponse | null>(null);
  const [panelHeight, setPanelHeight] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('zynq_terminal_height'));
      if (Number.isFinite(saved) && saved >= 120 && saved <= 720) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return 204;
  });
  const [isResizing, setIsResizing] = useState(false);
  const resizeDragRef = useRef<{ startY: number; startHeight: number } | null>(null);
  const [serialConnected, setSerialConnected] = useState(false);
  const [serialLabel, setSerialLabel] = useState('');
  const [serialRxBytes, setSerialRxBytes] = useState(0);
  const [samples, setSamples] = useState<number[]>([]);

  useEffect(() => {
    if (!isResizing) return;
    const handleMove = (e: MouseEvent) => {
      if (!resizeDragRef.current) return;
      const deltaY = resizeDragRef.current.startY - e.clientY;
      const maxH = Math.max(240, window.innerHeight - 160);
      const next = Math.max(120, Math.min(maxH, Math.round(resizeDragRef.current.startHeight + deltaY)));
      setPanelHeight(next);
    };
    const handleUp = () => {
      setIsResizing(false);
      resizeDragRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [isResizing]);

  useEffect(() => {
    try {
      window.localStorage.setItem('zynq_terminal_height', String(panelHeight));
    } catch {
      // ignore storage errors
    }
  }, [panelHeight]);

  const pipeline = useMemo(
    () => deriveBuildPipeline(builds, activeBuildStage, logs, cacheStatus),
    [builds, activeBuildStage, logs, cacheStatus]
  );

  const handleConnectionChange = useCallback(
    (connected: boolean, label: string) => {
      setSerialConnected(connected);
      setSerialLabel(label);
      if (!connected) {
        setSamples([]);
        setSerialRxBytes(0);
      }
      onSerialConnectionChange?.(connected, label);
    },
    [onSerialConnectionChange]
  );

  const handleSamplesReceived = useCallback(
    (incoming: number[]) => {
      if (scopePaused || incoming.length === 0) return;
      setSamples((prev) => {
        const merged = prev.concat(incoming);
        return merged.length > MAX_SCOPE_SAMPLES
          ? merged.slice(merged.length - MAX_SCOPE_SAMPLES)
          : merged;
      });
    },
    [scopePaused]
  );

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [logs, outputNotes, activeTab]);

  // Draw strictly REAL samples received over Web Serial (zero synthetic/fake waveforms)
  useEffect(() => {
    if (collapsed || activeTab !== 'telemetry') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);

    // Light oscilloscope reference grid
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1;
    for (let gx = 0; gx < w; gx += 48) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }
    for (let gy = 0; gy < h; gy += 28) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    if (samples.length < 2) {
      return;
    }

    const midX = Math.floor(w * 0.48);
    let minVal = Infinity;
    let maxVal = -Infinity;
    for (const v of samples) {
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
    const span = maxVal - minVal > 0 ? maxVal - minVal : 1;

    // Left half: Real time-domain waveform from hardware stream
    ctx.strokeStyle = '#2563EB';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i < samples.length; i++) {
      const px = 10 + (i / (samples.length - 1)) * (midX - 24);
      const norm = (samples[i] - minVal) / span;
      const py = h - 14 - norm * (h - 38);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // Divider
    ctx.strokeStyle = '#CBD5E1';
    ctx.beginPath();
    ctx.moveTo(midX, 8);
    ctx.lineTo(midX, h - 8);
    ctx.stroke();

    // Right half: Real DFT magnitude spectrum when enough samples are collected
    const specX0 = midX + 14;
    const specW = w - specX0 - 12;
    let peakText = 'Need ≥16 samples for DFT';
    if (samples.length >= 16) {
      const spectrumDb = computeSpectrumDb(samples);
      let maxBin = 1;
      for (let k = 1; k < spectrumDb.length; k++) {
        if (spectrumDb[k] > spectrumDb[maxBin]) maxBin = k;
      }
      const normFreq = (maxBin / samples.length).toFixed(3);
      peakText = `Peak Bin: ${maxBin}/${samples.length} (f/Fs=${normFreq})`;

      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let k = 0; k < spectrumDb.length; k++) {
        const px = specX0 + (k / (spectrumDb.length - 1)) * specW;
        const normDb = (spectrumDb[k] + 80) / 80;
        const py = h - 12 - normDb * (h - 34);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    } else {
      ctx.fillStyle = '#64748B';
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.fillText('Collecting samples for real DFT...', specX0 + 8, Math.floor(h / 2) + 4);
    }

    ctx.fillStyle = '#0F172A';
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.fillText(
      `${extScopeLabel ? '[JTAG/ILA CAPTURE]' : '[LIVE SERIAL]'} ${samples.length} samples | Min: ${minVal.toFixed(1)} | Max: ${maxVal.toFixed(1)}`,
      10,
      15
    );
    ctx.fillText(`Real DFT (dBFS rel) | ${peakText}`, specX0, 15);
  }, [activeTab, collapsed, extScopeLabel, samples]);

  const axiRows = useMemo(() => {
    const addrNodes = nodes.filter((n) => n.config?.baseAddress);
    return addrNodes.map((n) => {
      const baseStr = String(n.config.baseAddress);
      const isDma = n.type === 'dma_controller' || n.type === 'axi_vdma';
      const burst = Number(n.config.burstLength || 16);
      const bytes = burst * 4;
      return {
        id: n.id,
        master: isDma
          ? 'ps7_0/M_AXI_GP0 + S2MM->HP0'
          : 'ps7_0/M_AXI_GP0',
        slave: n.instanceName,
        addr: baseStr,
        aperture: '64 KB',
        protocol: isDma ? `AXI4 (${burst}x32b / ${bytes}B)` : 'AXI4-Lite (32-bit)',
      };
    });
  }, [nodes]);

  return (
    <div
      className={`relative bg-white border-t border-slate-200 flex flex-col shrink-0 ${
        collapsed ? 'h-8' : ''
      }`}
      style={collapsed ? undefined : { height: `${panelHeight}px` }}
    >
      {/* Drag Splitter Handle for Resizing Bottom Dock Height */}
      {!collapsed && (
        <div
          role="separator"
          aria-orientation="horizontal"
          title="Drag up/down to resize terminal height"
          onMouseDown={(e) => {
            e.preventDefault();
            resizeDragRef.current = { startY: e.clientY, startHeight: panelHeight };
            setIsResizing(true);
          }}
          className={`absolute left-0 right-0 -top-[3px] h-[6px] z-20 cursor-row-resize transition-colors ${
            isResizing ? 'bg-[#BFA90C]/70' : 'hover:bg-[#E5D35E]/80'
          }`}
        />
      )}
      {/* Terminal Tab Header */}
      <div className="h-8 px-2 border-b border-slate-200 bg-[#F8F9FB] flex items-center justify-between gap-2 shrink-0 overflow-hidden">
        <div className="flex items-center gap-0.5 min-w-0 overflow-x-auto">
          <button
            type="button"
            onClick={() => onChangeTab('output')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] rounded-t transition-colors whitespace-nowrap ${
              activeTab === 'output'
                ? 'text-slate-900 font-semibold border-b-2 border-slate-900 bg-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Play16Regular />
            <span>Output</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeTab('build')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] rounded-t transition-colors whitespace-nowrap ${
              activeTab === 'build'
                ? 'text-slate-900 font-semibold border-b-2 border-slate-900 bg-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {isRunning ? <Spinner size="extra-tiny" /> : <Code16Regular />}
            <span>Build &amp; Flash Log</span>
            {isRunning && (
              <span className="text-[10.5px] font-mono text-[#645905] font-medium">
                Running...
              </span>
            )}
            <span
              className="inline-flex items-center gap-[3px] ml-0.5"
              title={pipeline.stages.map((s) => `${s.label}: ${s.detail || 'Not built'}`).join(' | ')}
            >
              {pipeline.stages.map((st) => (
                <span
                  key={st.key}
                  className={`w-[7px] h-[7px] rounded-full inline-block ${
                    st.status === 'success'
                      ? 'bg-emerald-500'
                      : st.status === 'stale'
                      ? 'bg-amber-500'
                      : st.status === 'running'
                      ? 'bg-amber-500 animate-pulse'
                      : st.status === 'failed'
                      ? 'bg-red-500'
                      : 'bg-slate-300'
                  }`}
                />
              ))}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onChangeTab('serial')}
            title="Live USB-UART Serial Console (Web Serial API — 115200 8N1)"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] rounded-t transition-colors whitespace-nowrap ${
              activeTab === 'serial'
                ? 'text-slate-900 font-semibold border-b-2 border-slate-900 bg-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <PlugConnected16Regular />
            <span>Serial Client</span>
            {serialConnected && (
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onChangeTab('debug')}
            title="Visual PL + PS Debugger (Fault Doctor, Flight Recorder, Probe, Block Breakpoints, PL ILA)"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] rounded-t transition-colors whitespace-nowrap ${
              activeTab === 'debug'
                ? 'text-slate-900 font-semibold border-b-2 border-slate-900 bg-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Bug16Regular className="w-3.5 h-3.5" />
            <span>Debug</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeTab('axi')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] rounded-t transition-colors whitespace-nowrap ${
              activeTab === 'axi'
                ? 'text-slate-900 font-semibold border-b-2 border-slate-900 bg-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <span>AXI Address Map</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeTab('telemetry')}
            title="Live Waveform & FFT Scope driven strictly by real Web Serial samples from EBAZ4205"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] rounded-t transition-colors whitespace-nowrap ${
              activeTab === 'telemetry'
                ? 'text-slate-900 font-semibold border-b-2 border-slate-900 bg-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Pulse20Regular className="w-4 h-4" />
            <span>Waveform &amp; FFT</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {activeTab === 'build' && !collapsed && logs.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const blob = new Blob([logs.join('\n') + '\n'], {
                  type: 'text/plain;charset=utf-8',
                });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `${project.name.replace(/[^a-zA-Z0-9_]/g, '_')}-build-${new Date().toISOString().replace(/[:.]/g, '-')}.log`;
                a.click();
                URL.revokeObjectURL(url);
              }}
              title="Download Full Build & Flash Diagnostic Log (.log)"
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-950 px-2 py-0.5 border border-slate-200 rounded bg-white"
            >
              <ArrowDownload16Regular />
              <span>Export .log</span>
            </button>
          )}
          {activeTab === 'axi' && !collapsed && (
            <span className="text-[11px] font-mono text-slate-500 px-2 py-0.5 border border-slate-200 rounded bg-white">
              Vivado BD MMIO Map ({axiRows.length} slave{axiRows.length === 1 ? '' : 's'})
            </span>
          )}
          {activeTab === 'telemetry' && !collapsed && (
            <div className="flex items-center gap-1.5">
              <span
                className={`text-[10.5px] font-mono border rounded px-1.5 py-0.5 ${
                  serialConnected
                    ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                    : 'text-slate-600 bg-slate-100 border-slate-200'
                }`}
              >
                {serialConnected ? serialLabel || 'Connected' : 'Offline'}
              </span>
              {serialConnected && (
                <>
                  <button
                    type="button"
                    onClick={() => setScopePaused((p) => !p)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 hover:text-slate-950 px-2 py-0.5 border border-slate-200 rounded bg-white"
                  >
                    {scopePaused ? <Play16Regular /> : <Stop16Regular />}
                    <span>{scopePaused ? 'Resume' : 'Pause'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSamples([])}
                    title="Clear captured sample buffer"
                    className="p-1 rounded border border-slate-200 bg-white text-slate-600 hover:text-red-600"
                  >
                    <Delete16Regular className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={onToggleCollapse}
            title={collapsed ? 'Expand Terminal' : 'Collapse Terminal'}
            className="w-6 h-6 rounded flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-200/60"
          >
            {collapsed ? <ChevronUp16Regular /> : <ChevronDown16Regular />}
          </button>
        </div>
      </div>

      {/* Terminal Body */}
      <div
        ref={scrollRef}
        className={`flex-1 overflow-auto bg-white ${collapsed ? 'hidden' : ''}`}
      >
        {activeTab === 'build' && (
          <div className="flex flex-col min-h-full">
            {/* Compact Sticky Build Pipeline Bar (Synthesis -> P&R -> Bitstream -> SDK) */}
            <div className="sticky top-0 z-10 px-3 py-1.5 bg-[#F8F9FB] border-b border-slate-200 flex items-center justify-between gap-2 overflow-x-auto">
              <div className="flex items-center gap-1 shrink-0">
                {pipeline.stages.map((st, idx) => (
                  <div key={st.key} className="flex items-center gap-1 shrink-0">
                    <div
                      title={
                        st.tooltip ||
                        (st.detail ? `${st.label} — ${st.detail}` : `${st.label} — Not built`)
                      }
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] leading-tight ${
                        st.status === 'success'
                          ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900'
                          : st.status === 'stale'
                          ? 'bg-amber-50 border-amber-300 text-amber-900'
                          : st.status === 'running'
                          ? 'bg-[#FAF5D4] border-[#E5D35E] text-[#353004]'
                          : st.status === 'failed'
                          ? 'bg-red-50 border-red-200 text-red-800'
                          : 'bg-white border-slate-200 text-slate-500'
                      }`}
                    >
                      {st.status === 'success' ? (
                        <CheckmarkCircle16Filled className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      ) : st.status === 'stale' ? (
                        <Warning16Filled className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                      ) : st.status === 'running' ? (
                        <Spinner size="extra-tiny" />
                      ) : st.status === 'failed' ? (
                        <DismissCircle16Filled className="w-3.5 h-3.5 text-red-600 shrink-0" />
                      ) : (
                        <Circle16Regular className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                      )}
                      <span className="font-semibold whitespace-nowrap">{st.label}</span>
                      {st.detail && (
                        <span
                          className={`font-mono text-[10px] whitespace-nowrap ${
                            st.status === 'success'
                              ? st.cached
                                ? 'text-blue-700'
                                : 'text-emerald-700'
                              : st.status === 'stale'
                              ? 'text-amber-700'
                              : st.status === 'running'
                              ? 'text-[#645905]'
                              : st.status === 'failed'
                              ? 'text-red-600'
                              : 'text-slate-400'
                          }`}
                        >
                          {st.detail}
                        </span>
                      )}
                    </div>
                    {idx < pipeline.stages.length - 1 && (
                      <ChevronRight12Regular className="w-3 h-3 text-slate-300 shrink-0" />
                    )}
                  </div>
                ))}
              </div>
              {pipeline.statusSummary && (
                <span
                  title={pipeline.statusSummary.tooltip}
                  className={`text-[10.5px] font-mono whitespace-nowrap shrink-0 px-2 py-0.5 rounded border ${
                    pipeline.statusSummary.tone === 'stale'
                      ? 'bg-amber-50 border-amber-200 text-amber-800'
                      : 'bg-blue-50 border-blue-200 text-blue-700'
                  }`}
                >
                  {pipeline.statusSummary.label}
                </span>
              )}
            </div>

            <div className="p-3 font-mono text-[11.5px] leading-[1.55] text-slate-800 space-y-0.5">
              {logs.length === 0 ? (
                <div className="text-slate-500">
                  No build or flash runs recorded yet. Click &quot;Build (C/C++ SDK)&quot;, &quot;Program PL (JTAG)&quot;, or &quot;Deploy &amp; Run (JTAG)&quot;.
                </div>
              ) : (
                logs.map((line, i) => (
                  <div key={i} className={getLogLineClassName(line)}>
                    {line}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {activeTab === 'output' && (
          <div className="p-3 font-mono text-[11.5px] leading-[1.55] text-slate-600 space-y-0.5">
            {outputNotes.map((line, i) => (
              <div key={i} className={getLogLineClassName(line)}>
                {line}
              </div>
            ))}
          </div>
        )}

        {activeTab === 'axi' && (
          <div className="p-2">
            <table className="w-full text-left border-collapse font-mono text-[11.5px]">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-1 px-2 font-medium">BD Master Path</th>
                  <th className="py-1 px-2 font-medium">Target IP</th>
                  <th className="py-1 px-2 font-medium">Base Address</th>
                  <th className="py-1 px-2 font-medium">Aperture</th>
                  <th className="py-1 px-2 font-medium">Interface</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {axiRows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-3 px-2 text-slate-500">
                      No memory-mapped AXI slaves in current schematic. Add a DMA, FIR, IIC, SPI, UART, PWM, XADC, or GPIO IP block.
                    </td>
                  </tr>
                ) : (
                  axiRows.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50">
                      <td className="py-1 px-2 text-slate-700">{row.master}</td>
                      <td className="py-1 px-2 text-slate-900 font-medium">{row.slave}</td>
                      <td className="py-1 px-2 text-[#645905] font-medium tabular-nums">{row.addr}</td>
                      <td className="py-1 px-2 text-slate-600 tabular-nums">{row.aperture}</td>
                      <td className="py-1 px-2 text-slate-700">{row.protocol}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Keep SerialClientView mounted so Web Serial stays connected while viewing Waveform & FFT */}
        <div className={activeTab === 'serial' ? 'h-full' : 'hidden'}>
          <SerialClientView
            configuredPortHint={project.uartPort}
            onConnectionChange={handleConnectionChange}
            onSamplesReceived={handleSamplesReceived}
            onRxBytesChange={setSerialRxBytes}
          />
        </div>

        {/* Keep DebugPanel mounted so breakpoints, fault doctor, and ILA state persist across tab switches */}
        <div className={activeTab === 'debug' ? 'h-full' : 'hidden'}>
          <DebugPanel
            project={project}
            nodes={nodes}
            lastProbe={lastProbe}
            probeLoading={probeLoading}
            onRequestProbe={(opts) => onRequestProbe?.(opts)}
            onDiagnoseUpdate={(bh, haltedId) => onDiagnoseUpdate?.(bh, haltedId)}
            onBreakpointsChange={(ids) => onBreakpointsChange?.(ids)}
            onOpenCodeForNode={onOpenCodeForNode}
            focusViewSignal={debugFocusSignal}
            onSendSamplesToScope={(label, incoming) => {
              setExtIlaCapture(null);
              setExtScopeLabel(label);
              setSamples(incoming);
              onChangeTab('telemetry');
            }}
            onSendIlaToScope={(capture) => {
              setExtIlaCapture(capture);
              setExtScopeLabel(`PL ILA (${capture.triggerProbe} ${capture.triggerCondition})`);
              const primary = capture.signals.find((s) => s.width > 1) || capture.signals[0];
              if (primary) setSamples(primary.values);
              onChangeTab('telemetry');
            }}
          />
        </div>

        {activeTab === 'telemetry' && (
          <div className="relative h-full p-2">
            {extScopeLabel && samples.length >= 2 && (
              <div className="absolute top-3 right-3 z-10 inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#FAF5D4] border border-[#CFB904] text-[10px] font-mono font-semibold text-[#1F1B06]">
                <span>{extScopeLabel}</span>
                {extIlaCapture && (
                  <span>· {extIlaCapture.signals.length} sigs · trig@{extIlaCapture.triggerIndex}</span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setExtScopeLabel(null);
                    setExtIlaCapture(null);
                    if (!serialConnected) setSamples([]);
                  }}
                  className="ml-1 text-[#494107] hover:text-red-700"
                  title="Clear captured snapshot"
                >
                  ×
                </button>
              </div>
            )}
            <canvas
              ref={canvasRef}
              width={820}
              height={118}
              className="w-full h-full border border-slate-200 rounded bg-white block"
            />
            {((!serialConnected && !extScopeLabel) || samples.length < 2) && (
              <div className="absolute inset-2 rounded bg-white/85 flex flex-col items-center justify-center text-center px-4 gap-1.5">
                {!serialConnected && !extScopeLabel ? (
                  <>
                    <div className="text-[12px] font-semibold text-slate-800">
                      No device connected — waiting for real hardware data
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      Connect USB-UART via Serial Client, or capture JTAG CMA / PL ILA from Debug tab.
                    </div>
                    <button
                      type="button"
                      onClick={() => onChangeTab('serial')}
                      className="mt-1 inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-semibold bg-[#CFB904] text-[#1F1B06] hover:bg-[#BFA904]"
                    >
                      <PlugConnected16Regular className="w-3.5 h-3.5" />
                      <span>Open Serial Client</span>
                    </button>
                  </>
                ) : (
                  <>
                    <div className="text-[12px] font-semibold text-slate-800">
                      Serial connected ({serialRxBytes} B received) — waiting for numeric samples
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      Supported line formats: 2048 · 2048,1950,2100 · ADC:2048 · {`{"samples":[...]}`}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
