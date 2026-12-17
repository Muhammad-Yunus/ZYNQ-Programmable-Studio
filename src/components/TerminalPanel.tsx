import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown16Regular,
  ChevronUp16Regular,
  Code16Regular,
  Play16Regular,
  Pulse20Regular,
  Stop16Regular,
} from '@fluentui/react-icons';
import type { ProjectRecord, SchematicNode } from '../shared/types';

export type TerminalTab = 'output' | 'build' | 'axi' | 'telemetry';

interface TerminalPanelProps {
  activeTab: TerminalTab;
  onChangeTab: (tab: TerminalTab) => void;
  logs: string[];
  outputNotes: string[];
  isRunning: boolean;
  isLiveRunning: boolean;
  nodes: SchematicNode[];
  project: ProjectRecord;
  collapsed: boolean;
  onToggleCollapse: () => void;
}

// Compute real DFT magnitude spectrum over N time-domain samples
function computeSpectrumDb(samples: number[]): number[] {
  const N = samples.length;
  const half = N / 2;
  const mags: number[] = [];
  for (let k = 0; k < half; k++) {
    let re = 0;
    let im = 0;
    const step = (2 * Math.PI * k) / N;
    for (let n = 0; n < N; n++) {
      // Hann window
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * n) / (N - 1)));
      const x = samples[n] * w;
      re += x * Math.cos(step * n);
      im -= x * Math.sin(step * n);
    }
    const amp = Math.sqrt(re * re + im * im) / (N / 2);
    const db = 20 * Math.log10(Math.max(1e-4, amp));
    mags.push(Math.max(-80, Math.min(0, db)));
  }
  return mags;
}

export default function TerminalPanel({
  activeTab,
  onChangeTab,
  logs,
  outputNotes,
  isRunning,
  isLiveRunning,
  nodes,
  project,
  collapsed,
  onToggleCollapse,
}: TerminalPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [scopeActive, setScopeActive] = useState(true);
  const [toneMhz, setToneMhz] = useState(14.8);
  const [firEnabled, setFirEnabled] = useState(true);
  const [axiCycleOffset, setAxiCycleOffset] = useState(0);

  const adcNode = nodes.find((n) => n.type === 'adc_capture');
  const firNode = nodes.find((n) => n.type === 'fir_filter');
  const fftNode = nodes.find((n) => n.type === 'fft_dsp');
  const dmaNode = nodes.find((n) => n.type === 'dma_controller');

  const fsMsps = Number(adcNode?.config?.sampleRateMsps || project.clockFreqMhz || 125);
  const firTaps = Number(firNode?.config?.taps || 128);
  const fftPoints = Number(fftNode?.config?.fftSize || 4096);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [logs, outputNotes, activeTab]);

  // Real DSP Signal Synthesis + DFT Spectrum Plotter driven by actual schematic parameters
  useEffect(() => {
    if (collapsed || activeTab !== 'telemetry' || !scopeActive) return;
    let rafId = 0;
    let phase = 0;

    const draw = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);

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

      phase += isLiveRunning ? 0.14 : 0.06;

      // Synthesize 96 real discrete ADC samples at fsMsps
      const N = 96;
      const samples: number[] = [];
      const f1Norm = Math.min(0.45, toneMhz / fsMsps);
      const f2Norm = Math.min(0.48, (toneMhz * 2.4) / fsMsps);
      const cutoffNorm = 0.22; // FIR low-pass cutoff relative to Fs
      const firGain2 =
        firNode && firEnabled && f2Norm > cutoffNorm
          ? Math.max(0.02, 1 / (1 + Math.pow((f2Norm - cutoffNorm) * (firTaps / 8), 2)))
          : 1;

      for (let n = 0; n < N; n++) {
        const s1 = 0.72 * Math.sin(2 * Math.PI * f1Norm * n + phase);
        const s2 = 0.36 * firGain2 * Math.sin(2 * Math.PI * f2Norm * n + phase * 1.3);
        const quantNoise = Math.sin(n * 19.3 + phase * 3.1) * 0.015;
        samples.push(s1 + s2 + quantNoise);
      }

      const spectrumDb = computeSpectrumDb(samples);
      let maxBin = 1;
      for (let k = 1; k < spectrumDb.length; k++) {
        if (spectrumDb[k] > spectrumDb[maxBin]) maxBin = k;
      }
      const detectedPeakMhz = ((maxBin / N) * fsMsps).toFixed(2);

      // Left half: Time-domain waveform
      const midX = Math.floor(w * 0.48);
      ctx.strokeStyle = '#2563EB';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const px = 10 + (i / (N - 1)) * (midX - 24);
        const py = h / 2 + 4 - samples[i] * (h * 0.33);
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

      // Right half: Real computed FFT magnitude spectrum (dBFS)
      const specX0 = midX + 14;
      const specW = w - specX0 - 12;
      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let k = 0; k < spectrumDb.length; k++) {
        const px = specX0 + (k / (spectrumDb.length - 1)) * specW;
        const normDb = (spectrumDb[k] + 80) / 80;
        const py = h - 12 - normDb * (h - 32);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      ctx.fillStyle = '#0F172A';
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.fillText(
        `${adcNode ? adcNode.label : project.name} @ ${fsMsps} MSPS (Tone ${toneMhz.toFixed(1)} MHz)`,
        10,
        15
      );
      ctx.fillText(
        `${fftNode ? `${fftPoints}-pt FFT` : 'Spectrum'} | Peak: ${detectedPeakMhz} MHz | FIR: ${
          firNode ? (firEnabled ? `${firTaps}-tap ON` : 'Bypassed') : 'None'
        }`,
        specX0,
        15
      );

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [
    activeTab,
    adcNode,
    collapsed,
    fftNode,
    fftPoints,
    firEnabled,
    firNode,
    firTaps,
    fsMsps,
    isLiveRunning,
    project.name,
    scopeActive,
    toneMhz,
  ]);

  const axiRows = useMemo(() => {
    const addrNodes = nodes.filter((n) => n.config?.baseAddress);
    return addrNodes.map((n, idx) => {
      const baseNum = parseInt(String(n.config.baseAddress), 16) || 0x40000000;
      const offsetAddr = `0x${(baseNum + axiCycleOffset * 0x40).toString(16).toUpperCase()}`;
      const burst = Number(n.config.burstLength || 16);
      const bytes = burst * 4;
      return {
        id: n.id,
        master:
          n.type === 'dma_controller' || idx > 0
            ? 'axi_dma_0/M_AXI_S2MM'
            : 'ps7_0/M_AXI_GP0',
        slave: n.instanceName,
        addr: offsetAddr,
        burst: `${burst}x32b (${bytes}B)`,
        status: dmaNode ? 'OKAY (AXI4)' : 'OKAY (AXI4-Lite)',
      };
    });
  }, [axiCycleOffset, dmaNode, nodes]);

  return (
    <div
      className={`bg-white border-t border-slate-200 flex flex-col shrink-0 transition-all ${
        collapsed ? 'h-8' : 'h-[172px]'
      }`}
    >
      {/* Terminal Tab Header */}
      <div className="h-8 px-3 border-b border-slate-200 bg-[#F8F9FB] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-1">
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
            <Code16Regular />
            <span>Build &amp; Flash Log</span>
            {isRunning && (
              <span className="text-[10px] font-mono text-blue-600">(Streaming)</span>
            )}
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
            <span>AXI Bus Monitor</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeTab('telemetry')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] rounded-t transition-colors whitespace-nowrap ${
              activeTab === 'telemetry'
                ? 'text-slate-900 font-semibold border-b-2 border-slate-900 bg-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Pulse20Regular className="w-4 h-4" />
            <span>Live Telemetry</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          {activeTab === 'axi' && !collapsed && (
            <button
              type="button"
              onClick={() => setAxiCycleOffset((c) => c + 1)}
              className="text-[11px] font-medium text-slate-700 hover:text-slate-950 px-2 py-0.5 border border-slate-200 rounded bg-white"
            >
              Step AXI Burst
            </button>
          )}
          {activeTab === 'telemetry' && !collapsed && (
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1 text-[11px] text-slate-600">
                <span>Tone:</span>
                <input
                  type="range"
                  min={4}
                  max={Math.max(20, Math.floor(fsMsps * 0.44))}
                  step={0.5}
                  value={toneMhz}
                  onChange={(e) => setToneMhz(Number(e.target.value))}
                  className="w-20 accent-blue-600"
                />
                <span className="font-mono w-14 tabular-nums">{toneMhz.toFixed(1)}MHz</span>
              </label>
              {firNode && (
                <button
                  type="button"
                  onClick={() => setFirEnabled((v) => !v)}
                  className={`text-[11px] font-medium px-2 py-0.5 border rounded ${
                    firEnabled
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-white text-slate-600 border-slate-200'
                  }`}
                >
                  FIR {firEnabled ? 'ON' : 'Bypass'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setScopeActive((s) => !s)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 hover:text-slate-950 px-2 py-0.5 border border-slate-200 rounded bg-white"
              >
                {scopeActive ? <Stop16Regular /> : <Play16Regular />}
                <span>{scopeActive ? 'Pause' : 'Run'}</span>
              </button>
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
      {!collapsed && (
        <div ref={scrollRef} className="flex-1 overflow-auto bg-white">
          {activeTab === 'build' && (
            <div className="p-3 font-mono text-[11.5px] leading-[1.55] text-slate-800 space-y-0.5">
              {logs.length === 0 ? (
                <div className="text-slate-500">
                  No build logs yet. Click "Build (C/C++ SDK)", "Vivado Bitstream", or "Deploy & Run (FreeRTOS)".
                </div>
              ) : (
                logs.map((line, i) => (
                  <div
                    key={i}
                    className={
                      line.includes('[ERROR]')
                        ? 'text-red-600 font-medium'
                        : line.includes('[INFO]') || line.includes('[OK]') || line.includes('Done.')
                        ? 'text-slate-900'
                        : 'text-slate-700'
                    }
                  >
                    {line}
                  </div>
                ))
              )}
            </div>
          )}

          {activeTab === 'output' && (
            <div className="p-3 font-mono text-[11.5px] leading-[1.55] text-slate-700 space-y-0.5">
              {outputNotes.map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          )}

          {activeTab === 'axi' && (
            <div className="p-2">
              <table className="w-full text-left border-collapse font-mono text-[11.5px]">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-1 px-2 font-medium">Master Interface</th>
                    <th className="py-1 px-2 font-medium">Target IP</th>
                    <th className="py-1 px-2 font-medium">AXI Address</th>
                    <th className="py-1 px-2 font-medium">Burst</th>
                    <th className="py-1 px-2 font-medium">Protocol</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {axiRows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-3 px-2 text-slate-500">
                        No memory-mapped AXI slaves in current schematic. Add a DMA, FIR, or GPIO IP block.
                      </td>
                    </tr>
                  ) : (
                    axiRows.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-50">
                        <td className="py-1 px-2 text-slate-700">{row.master}</td>
                        <td className="py-1 px-2 text-slate-900 font-medium">{row.slave}</td>
                        <td className="py-1 px-2 text-blue-700 tabular-nums">{row.addr}</td>
                        <td className="py-1 px-2 text-slate-600 tabular-nums">{row.burst}</td>
                        <td className="py-1 px-2 text-emerald-700">{row.status}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {activeTab === 'telemetry' && (
            <div className="h-full p-2 flex items-center gap-3">
              <canvas
                ref={canvasRef}
                width={820}
                height={118}
                className="w-full h-full border border-slate-200 rounded bg-white"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
