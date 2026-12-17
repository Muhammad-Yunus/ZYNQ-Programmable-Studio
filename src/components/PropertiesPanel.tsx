import { useEffect, useState } from 'react';
import { Button, Dropdown, Field, Input, Option } from '@fluentui/react-components';
import { Code16Regular, Copy16Regular, Checkmark16Regular, Open16Regular } from '@fluentui/react-icons';
import { getBlockLibraryItem, getNodeDomain } from '../shared/blockTemplates';
import { ALL_ASSIGNABLE_EBAZ_PINS } from '../shared/ebaz4205Pins';
import type {
  BlockImplementationBundle,
  HeaderGroup,
  PinMapping,
  SchematicNode,
} from '../shared/types';
import type { CodeFileTab } from './CodePanel';

export type NodeInspectorTab = 'config' | 'hw' | 'driver';

interface PropertiesPanelProps {
  node: SchematicNode | null;
  pins: PinMapping[];
  projectId: number;
  bundle?: BlockImplementationBundle | null;
  requestedSubTab?: { tab: NodeInspectorTab; seq: number } | null;
  onUpdateNode: (updated: SchematicNode) => void;
  onAssignNodePin: (mapping: PinMapping) => Promise<void>;
  onOpenCodeFile?: (tab: CodeFileTab) => void;
}

export default function PropertiesPanel({
  node,
  pins,
  projectId,
  bundle = null,
  requestedSubTab = null,
  onUpdateNode,
  onAssignNodePin,
  onOpenCodeFile,
}: PropertiesPanelProps) {
  const [subTab, setSubTab] = useState<NodeInspectorTab>('config');
  const [driverView, setDriverView] = useState<'header' | 'source'>('source');
  const [copiedCode, setCopiedCode] = useState(false);

  useEffect(() => {
    if (requestedSubTab) {
      setSubTab(requestedSubTab.tab);
    }
  }, [requestedSubTab]);

  useEffect(() => {
    if (node && getNodeDomain(node) === 'ps' && subTab === 'hw') {
      setSubTab('driver');
    }
  }, [node, subTab]);

  if (!node) {
    return (
      <div className="p-4 text-[12px] text-slate-500">
        Select a block on the schematic canvas to inspect its AXI parameters, EBAZ4205 pins, synthesized Verilog RTL, and Vitis C Driver.
      </div>
    );
  }

  const updateField = (key: string, value: string | number) => {
    const nextConfig = { ...node.config, [key]: value };
    let nextSubtitle = node.subtitle;

    if (key === 'baseAddress' && node.type === 'dma_controller') {
      nextSubtitle = `Scatter-Gather S2MM\nBase: ${value}`;
    } else if (key === 'clockFreqMhz' && node.type === 'clock_gen') {
      nextSubtitle = `Pin ${nextConfig.pinAssignment || 'N18'} - ${value} MHz`;
    } else if (key === 'taps' && node.type === 'fir_filter') {
      nextSubtitle = `${value}-tap`;
    } else if (key === 'fftSize' && node.type === 'fft_dsp') {
      nextSubtitle = `${value}-pt Complex FFT\nARM NEON SIMD`;
    }

    onUpdateNode({
      ...node,
      subtitle: nextSubtitle,
      config: nextConfig,
    });
  };

  const currentPinMapping = pins.find((p) => p.nodeId === node.id);
  const currentPinVal = String(
    currentPinMapping?.ebazPin || node.config.pinAssignment || 'Unassigned'
  );

  const handlePinSelect = async (pinVal: string) => {
    const opt = ALL_ASSIGNABLE_EBAZ_PINS.find((o) => o.pin === pinVal);
    updateField('pinAssignment', pinVal);
    if (opt) {
      await onAssignNodePin({
        projectId,
        nodeId: node.id,
        signalName: `${node.instanceName}_${opt.pin}`,
        ebazPin: opt.pin,
        headerGroup: opt.headerGroup as HeaderGroup,
        ioStandard: opt.defaultIoStandard,
        direction: node.category === 'clock' || node.type === 'adc_capture' ? 'in' : 'out',
      });
    }
  };

  const domain = getNodeDomain(node);
  const vlnv = node.vlnv || getBlockLibraryItem(node.type)?.vlnv || 'custom:ip:block';

  const activeCodeText =
    subTab === 'hw'
      ? bundle?.hwCode || '// No Verilog source preview available.'
      : driverView === 'header'
      ? bundle?.driverHeaderCode || '// No C header preview available.'
      : bundle?.driverSourceCode || '// No C source preview available.';

  const handleCopyActiveCode = async () => {
    await navigator.clipboard.writeText(activeCodeText);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 1500);
  };

  return (
    <div className="p-3 space-y-3 bg-white">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-100 pb-2">
        <div className="text-[12.5px] font-semibold text-slate-900 truncate">
          {node.label}{' '}
          <span className="font-mono text-[11px] font-normal text-slate-500">
            [{node.type}]
          </span>
        </div>
        <span
          className={`text-[10.5px] font-mono font-semibold px-1.5 py-0.5 rounded border ${
            domain === 'pl'
              ? 'bg-amber-50 text-amber-900 border-amber-300'
              : 'bg-slate-900 text-white border-slate-900'
          }`}
        >
          {domain === 'pl' ? 'PL: RTL + Vitis C' : 'PS: FreeRTOS C'}
        </span>
      </div>

      {/* Unified Block Packaging Sub-Tabs */}
      <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded border border-slate-200">
        <button
          type="button"
          onClick={() => setSubTab('config')}
          className={`flex-1 py-1 px-2 rounded-xs text-[11px] font-medium transition-colors ${
            subTab === 'config'
              ? 'bg-white text-slate-900 font-semibold shadow-2xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Config &amp; Pins
        </button>
        {domain === 'pl' && (
          <button
            type="button"
            onClick={() => setSubTab('hw')}
            className={`flex-1 py-1 px-2 rounded-xs text-[11px] font-medium transition-colors ${
              subTab === 'hw'
                ? 'bg-amber-50 text-amber-900 font-semibold border border-amber-300'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Verilog ({bundle?.hwKind === 'verilog_rtl' ? '.v' : 'BD IP'})
          </button>
        )}
        <button
          type="button"
          onClick={() => setSubTab('driver')}
          className={`flex-1 py-1 px-2 rounded-xs text-[11px] font-medium transition-colors ${
            subTab === 'driver'
              ? 'bg-blue-50 text-blue-900 font-semibold border border-blue-300'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          {domain === 'pl' ? 'Vitis C Driver' : 'FreeRTOS C Task'}
        </button>
      </div>

      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#F8F9FB] border border-slate-200 text-[11px]">
        <span className="font-medium text-slate-700 truncate">
          {domain === 'pl'
            ? bundle?.hwSummary || 'PL Fabric (Bitstream + PS Vitis Driver)'
            : 'PS Cortex-A9 (FreeRTOS Software Only · 0 PL LUTs)'}
        </span>
        <span className="font-mono text-[10.5px] text-slate-500 truncate shrink-0">{vlnv}</span>
      </div>

      {subTab === 'config' && (
        <div className="grid grid-cols-2 gap-2.5">
          <Field label="Block Label" size="small">
            <Input
              size="small"
              value={node.label}
              onChange={(_, d) => onUpdateNode({ ...node, label: d.value })}
            />
          </Field>

          <Field label="Instance Name" size="small">
            <Input
              size="small"
              value={node.instanceName}
              onChange={(_, d) => onUpdateNode({ ...node, instanceName: d.value })}
            />
          </Field>

          {node.config.baseAddress !== undefined && (
            <Field label="Base Address" size="small">
              <Input
                size="small"
                className="font-mono"
                value={String(node.config.baseAddress)}
                onChange={(_, d) => updateField('baseAddress', d.value)}
              />
            </Field>
          )}

          {node.config.dmaHeap !== undefined && (
            <Field label="DMA Heap / CMA Pool" size="small">
              <Input
                size="small"
                className="font-mono"
                value={String(node.config.dmaHeap)}
                onChange={(_, d) => updateField('dmaHeap', d.value)}
              />
            </Field>
          )}

          {node.config.bufferSize !== undefined && (
            <Field label="Buffer Size (Bytes)" size="small">
              <Input
                size="small"
                className="font-mono"
                value={String(node.config.bufferSize)}
                onChange={(_, d) => updateField('bufferSize', d.value)}
              />
            </Field>
          )}

          {node.config.burstLength !== undefined && (
            <Field label="Burst Length" size="small">
              <Input
                size="small"
                type="number"
                className="font-mono"
                value={String(node.config.burstLength)}
                onChange={(_, d) => updateField('burstLength', Number(d.value) || 16)}
              />
            </Field>
          )}

          {node.config.clockFreqMhz !== undefined && (
            <Field label="Clock Frequency (MHz)" size="small">
              <Input
                size="small"
                type="number"
                className="font-mono"
                value={String(node.config.clockFreqMhz)}
                onChange={(_, d) => updateField('clockFreqMhz', Number(d.value) || 50)}
              />
            </Field>
          )}

          {node.config.taps !== undefined && (
            <Field label="FIR Filter Taps" size="small">
              <Input
                size="small"
                type="number"
                className="font-mono"
                value={String(node.config.taps)}
                onChange={(_, d) => updateField('taps', Number(d.value) || 128)}
              />
            </Field>
          )}

          {node.config.fftSize !== undefined && (
            <Field label="FFT Points" size="small">
              <Dropdown
                size="small"
                value={String(node.config.fftSize)}
                selectedOptions={[String(node.config.fftSize)]}
                onOptionSelect={(_, d) =>
                  d.optionValue && updateField('fftSize', Number(d.optionValue))
                }
              >
                <Option value="1024">1024</Option>
                <Option value="2048">2048</Option>
                <Option value="4096">4096</Option>
                <Option value="8192">8192</Option>
              </Dropdown>
            </Field>
          )}

          <Field label="Pin Assignment (EBAZ4205)" size="small">
            <Dropdown
              size="small"
              value={currentPinVal}
              selectedOptions={[currentPinVal]}
              onOptionSelect={(_, d) => {
                if (d.optionValue) void handlePinSelect(d.optionValue);
              }}
            >
              {ALL_ASSIGNABLE_EBAZ_PINS.map((opt) => (
                <Option key={opt.pin} value={opt.pin}>
                  {opt.label}
                </Option>
              ))}
            </Dropdown>
          </Field>
        </div>
      )}

      {subTab === 'hw' && domain === 'pl' && bundle && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-mono font-semibold text-amber-900 truncate">
              {bundle.hwKind === 'verilog_rtl' ? `rtl/${bundle.hwFilename}` : `vivado_bd/${bundle.hwFilename}`}
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <Button
                size="small"
                appearance="subtle"
                icon={copiedCode ? <Checkmark16Regular /> : <Copy16Regular />}
                onClick={() => void handleCopyActiveCode()}
                title="Copy Verilog"
              />
              {onOpenCodeFile && (
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<Open16Regular />}
                  onClick={() =>
                    onOpenCodeFile(
                      bundle.hwKind === 'verilog_rtl' ? `rtl:${bundle.hwFilename}` : 'tcl'
                    )
                  }
                >
                  Code Tab
                </Button>
              )}
            </div>
          </div>
          <pre className="p-2.5 rounded border border-slate-200 bg-[#F8F9FB] text-[10.5px] leading-[1.45] font-mono text-slate-900 overflow-x-auto max-h-[340px]">
            {bundle.hwCode}
          </pre>
        </div>
      )}

      {subTab === 'driver' && bundle && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setDriverView('source')}
                className={`px-2 py-0.5 rounded font-mono text-[10.5px] border ${
                  driverView === 'source'
                    ? 'bg-blue-50 text-blue-700 border-blue-200 font-semibold'
                    : 'bg-white text-slate-600 border-slate-200'
                }`}
              >
                {bundle.driverSourceFilename}
              </button>
              <button
                type="button"
                onClick={() => setDriverView('header')}
                className={`px-2 py-0.5 rounded font-mono text-[10.5px] border ${
                  driverView === 'header'
                    ? 'bg-blue-50 text-blue-700 border-blue-200 font-semibold'
                    : 'bg-white text-slate-600 border-slate-200'
                }`}
              >
                {bundle.driverHeaderFilename}
              </button>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <Button
                size="small"
                appearance="subtle"
                icon={copiedCode ? <Checkmark16Regular /> : <Copy16Regular />}
                onClick={() => void handleCopyActiveCode()}
                title="Copy C Driver"
              />
              {onOpenCodeFile && (
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<Open16Regular />}
                  onClick={() =>
                    onOpenCodeFile(
                      `drv:${
                        driverView === 'header'
                          ? bundle.driverHeaderFilename
                          : bundle.driverSourceFilename
                      }`
                    )
                  }
                >
                  Code Tab
                </Button>
              )}
            </div>
          </div>

          <div className="px-2 py-1 rounded bg-blue-50/60 border border-blue-100 text-[10.5px] text-blue-900 flex items-center gap-1.5">
            <Code16Regular className="shrink-0" />
            <span className="truncate">{bundle.driverSummary}</span>
          </div>

          <pre className="p-2.5 rounded border border-slate-200 bg-[#F8F9FB] text-[10.5px] leading-[1.45] font-mono text-slate-900 overflow-x-auto max-h-[340px]">
            {activeCodeText}
          </pre>
        </div>
      )}
    </div>
  );
}
