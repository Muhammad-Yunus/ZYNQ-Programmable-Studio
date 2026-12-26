import { useEffect, useMemo, useState } from 'react';
import { Button, Dropdown, Field, Input, Option } from '@fluentui/react-components';
import {
  Add16Regular,
  Checkmark16Regular,
  Code16Regular,
  Copy16Regular,
  Delete16Regular,
  Open16Regular,
} from '@fluentui/react-icons';
import { getBlockLibraryItem, getNodeDomain } from '../shared/blockTemplates';
import { ALL_ASSIGNABLE_EBAZ_PINS } from '../shared/ebaz4205Pins';
import {
  findPinForSlot,
  getExternalPinSpec,
  pickHeaderGroupPins,
} from '../shared/ioPinSpecs';
import { getPinSide } from '../shared/schematicLayout';
import type {
  BlockImplementationBundle,
  HeaderGroup,
  PinMapping,
  PinPort,
  SchematicNode,
  SignalType,
} from '../shared/types';
import type { CodeFileTab } from './CodePanel';

export type NodeInspectorTab = 'config' | 'hw' | 'driver';

interface PropertiesPanelProps {
  node: SchematicNode | null;
  pins: PinMapping[];
  allNodes?: SchematicNode[];
  projectId: number;
  bundle?: BlockImplementationBundle | null;
  requestedSubTab?: { tab: NodeInspectorTab; seq: number } | null;
  onUpdateNode: (updated: SchematicNode) => void;
  onSaveNodePins: (nodeId: string, nodePins: PinMapping[]) => Promise<void>;
  onOpenCodeFile?: (tab: CodeFileTab) => void;
}

export default function PropertiesPanel({
  node,
  pins,
  allNodes = [],
  projectId,
  bundle = null,
  requestedSubTab = null,
  onUpdateNode,
  onSaveNodePins,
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

  const pinSpec = useMemo(() => (node ? getExternalPinSpec(node.type) : null), [node]);

  if (!node || !pinSpec) {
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
    } else if (node.type === 'ps_lwip' && ['ipMode', 'staticIp', 'tcpPort'].includes(key)) {
      const mode = String(nextConfig.ipMode || 'static');
      const ip = String(nextConfig.staticIp || '192.168.1.110');
      const port = Number(nextConfig.tcpPort || 5001);
      nextSubtitle = mode === 'dhcp' ? `TCP :${port}\nDHCP (fb ${ip})` : `TCP :${port}\n${ip}`;
    }

    onUpdateNode({
      ...node,
      subtitle: nextSubtitle,
      config: nextConfig,
    });
  };

  const nodePins = pins.filter((p) => p.nodeId === node.id);
  const otherPinOwner = new Map<string, string>();
  for (const p of pins) {
    if (p.nodeId !== node.id && !/^MIO/i.test(p.ebazPin)) {
      const ownerNode = allNodes.find((n) => n.id === p.nodeId);
      otherPinOwner.set(
        p.ebazPin.toUpperCase(),
        ownerNode?.instanceName || ownerNode?.label || p.nodeId
      );
    }
  }

  const assignablePlPins = ALL_ASSIGNABLE_EBAZ_PINS.filter(
    (opt) => opt.headerGroup !== 'SD' && opt.headerGroup !== 'EMIO_ETH'
  );

  const materializePlPins = (overrideSlotKey?: string, nextPin?: string): PinMapping[] => {
    return pinSpec.slots.map((slot, idx) => {
      const existing = findPinForSlot(nodePins, slot.slotKey, idx);
      const pinVal =
        overrideSlotKey === slot.slotKey && nextPin
          ? nextPin
          : existing?.ebazPin || slot.defaultPin;
      const opt = ALL_ASSIGNABLE_EBAZ_PINS.find(
        (o) => o.pin.toUpperCase() === pinVal.toUpperCase()
      );
      return {
        projectId,
        nodeId: node.id,
        signalName: slot.slotKey,
        ebazPin: pinVal,
        headerGroup: (opt?.headerGroup || existing?.headerGroup || slot.defaultHeaderGroup) as HeaderGroup,
        ioStandard: 'LVCMOS33',
        direction: slot.direction,
      };
    });
  };

  const handleSlotPinChange = async (slotKey: string, pinVal: string) => {
    const updated = materializePlPins(slotKey, pinVal);
    await onSaveNodePins(node.id, updated);
  };

  const handleMapToHeaderGroup = async (headerId: 'DATA1' | 'DATA2' | 'DATA3') => {
    const otherUsed = new Set(
      pins
        .filter((p) => p.nodeId !== node.id && !/^MIO/i.test(p.ebazPin))
        .map((p) => p.ebazPin.toUpperCase())
    );
    const assigned = pickHeaderGroupPins(headerId, pinSpec.slots, otherUsed);
    const mapped: PinMapping[] = assigned.map(({ slot, pin, headerGroup }) => ({
      projectId,
      nodeId: node.id,
      signalName: slot.slotKey,
      ebazPin: pin,
      headerGroup,
      ioStandard: 'LVCMOS33',
      direction: slot.direction,
    }));
    await onSaveNodePins(node.id, mapped);
  };

  const effectiveGpioPins: PinMapping[] =
    pinSpec.mode === 'pl_variable_gpio'
      ? nodePins.length > 0
        ? nodePins
        : pinSpec.slots.slice(0, 2).map((slot) => ({
            projectId,
            nodeId: node.id,
            signalName: slot.slotKey,
            ebazPin: slot.defaultPin,
            headerGroup: slot.defaultHeaderGroup,
            ioStandard: 'LVCMOS33',
            direction: slot.direction,
          }))
      : [];

  const handleGpioPinEdit = async (
    idx: number,
    patch: Partial<Pick<PinMapping, 'ebazPin' | 'direction' | 'signalName'>>
  ) => {
    const nextList = effectiveGpioPins.map((p, i) => {
      if (i !== idx) return p;
      const nextPin = patch.ebazPin ?? p.ebazPin;
      const opt = ALL_ASSIGNABLE_EBAZ_PINS.find(
        (o) => o.pin.toUpperCase() === nextPin.toUpperCase()
      );
      return {
        ...p,
        ...patch,
        ebazPin: nextPin,
        headerGroup: (opt?.headerGroup || p.headerGroup) as HeaderGroup,
        ioStandard: 'LVCMOS33',
      };
    });
    await onSaveNodePins(node.id, nextList);
  };

  const handleAddGpioPin = async () => {
    if (effectiveGpioPins.length >= (pinSpec.maxCount || 8)) return;
    const used = new Set(pins.map((p) => p.ebazPin.toUpperCase()));
    const nextIdx = effectiveGpioPins.length;
    const fallbackSlot = pinSpec.slots[nextIdx];
    const freePin =
      assignablePlPins.find(
        (o) =>
          o.pin !== 'N18' &&
          !used.has(o.pin.toUpperCase()) &&
          !effectiveGpioPins.some((ep) => ep.ebazPin.toUpperCase() === o.pin.toUpperCase())
      ) || assignablePlPins[0];
    const chosenPin =
      fallbackSlot &&
      !used.has(fallbackSlot.defaultPin.toUpperCase()) &&
      !effectiveGpioPins.some((ep) => ep.ebazPin.toUpperCase() === fallbackSlot.defaultPin.toUpperCase())
        ? fallbackSlot.defaultPin
        : freePin.pin;
    const chosenOpt = ALL_ASSIGNABLE_EBAZ_PINS.find((o) => o.pin === chosenPin);
    await onSaveNodePins(node.id, [
      ...effectiveGpioPins,
      {
        projectId,
        nodeId: node.id,
        signalName: `GPIO_${nextIdx}`,
        ebazPin: chosenPin,
        headerGroup: (chosenOpt?.headerGroup || 'DATA2') as HeaderGroup,
        ioStandard: 'LVCMOS33',
        direction: fallbackSlot?.direction || 'inout',
      },
    ]);
  };

  const handleRemoveGpioPin = async (idx: number) => {
    if (effectiveGpioPins.length <= (pinSpec.minCount || 1)) return;
    const nextList = effectiveGpioPins.filter((_, i) => i !== idx);
    await onSaveNodePins(node.id, nextList);
  };

  const leftPorts = node.pins.filter((p) => getPinSide(p) === 'left');
  const rightPorts = node.pins.filter((p) => getPinSide(p) === 'right');

  const handleAddPort = (side: 'left' | 'right') => {
    const count = side === 'left' ? leftPorts.length : rightPorts.length;
    const idPrefix = side === 'left' ? 'in' : 'out';
    let idx = count;
    while (node.pins.some((p) => p.id === `${idPrefix}_${idx}`)) {
      idx++;
    }
    const newPort: PinPort = {
      id: `${idPrefix}_${idx}`,
      label: side === 'left' ? `in${idx}` : `out${idx}`,
      side,
      direction: side === 'left' ? 'in' : 'out',
      signalType: 'axi_stream',
    };
    onUpdateNode({ ...node, pins: [...node.pins, newPort] });
  };

  const handleUpdatePort = (pinId: string, patch: Partial<Pick<PinPort, 'label' | 'signalType'>>) => {
    onUpdateNode({
      ...node,
      pins: node.pins.map((p) => (p.id === pinId ? { ...p, ...patch } : p)),
    });
  };

  const handleRemovePort = (pinId: string) => {
    if (node.pins.length <= 1) return;
    onUpdateNode({
      ...node,
      pins: node.pins.filter((p) => p.id !== pinId),
    });
  };

  const hasDedicatedClockGen =
    allNodes.some((n) => n.id !== node.id && n.type === 'clock_gen') ||
    pins.some((p) => p.nodeId !== node.id && p.ebazPin.toUpperCase() === 'N18');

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
              ? 'bg-[#F6EEB8] text-[#353004] font-semibold border border-[#CFB904]'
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
        <div className="grid grid-cols-[repeat(auto-fit,minmax(165px,1fr))] gap-2.5">
          <Field label="Block Label" size="small" className="min-w-0">
            <Input
              size="small"
              style={{ minWidth: 0, width: '100%' }}
              value={node.label}
              onChange={(_, d) => onUpdateNode({ ...node, label: d.value })}
            />
          </Field>

          <Field label="Instance Name" size="small" className="min-w-0">
            <Input
              size="small"
              style={{ minWidth: 0, width: '100%' }}
              value={node.instanceName}
              onChange={(_, d) => onUpdateNode({ ...node, instanceName: d.value })}
            />
          </Field>

          {node.config.baseAddress !== undefined && (
            <Field label="Base Address" size="small" className="min-w-0">
              <Input
                size="small"
                className="font-mono"
                style={{ minWidth: 0, width: '100%' }}
                value={String(node.config.baseAddress)}
                onChange={(_, d) => updateField('baseAddress', d.value)}
              />
            </Field>
          )}

          {node.config.dmaHeap !== undefined && (
            <Field label="DMA Heap / CMA Pool" size="small" className="min-w-0">
              <Input
                size="small"
                className="font-mono"
                style={{ minWidth: 0, width: '100%' }}
                value={String(node.config.dmaHeap)}
                onChange={(_, d) => updateField('dmaHeap', d.value)}
              />
            </Field>
          )}

          {node.config.bufferSize !== undefined && (
            <Field label="Buffer Size (Bytes)" size="small" className="min-w-0">
              <Input
                size="small"
                className="font-mono"
                style={{ minWidth: 0, width: '100%' }}
                value={String(node.config.bufferSize)}
                onChange={(_, d) => updateField('bufferSize', d.value)}
              />
            </Field>
          )}

          {node.config.burstLength !== undefined && (
            <Field label="Burst Length" size="small" className="min-w-0">
              <Input
                size="small"
                type="number"
                className="font-mono"
                style={{ minWidth: 0, width: '100%' }}
                value={String(node.config.burstLength)}
                onChange={(_, d) => updateField('burstLength', Number(d.value) || 16)}
              />
            </Field>
          )}

          {node.config.clockFreqMhz !== undefined && (
            <Field label="Clock Frequency (MHz)" size="small" className="min-w-0">
              <Input
                size="small"
                type="number"
                className="font-mono"
                style={{ minWidth: 0, width: '100%' }}
                value={String(node.config.clockFreqMhz)}
                onChange={(_, d) => updateField('clockFreqMhz', Number(d.value) || 50)}
              />
            </Field>
          )}

          {node.config.taps !== undefined && (
            <Field label="FIR Filter Taps" size="small" className="min-w-0">
              <Input
                size="small"
                type="number"
                className="font-mono"
                style={{ minWidth: 0, width: '100%' }}
                value={String(node.config.taps)}
                onChange={(_, d) => updateField('taps', Number(d.value) || 128)}
              />
            </Field>
          )}

          {node.config.fftSize !== undefined && (
            <Field label="FFT Points" size="small" className="min-w-0">
              <Dropdown
                size="small"
                style={{ minWidth: 0, width: '100%' }}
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

          {node.type === 'ps_lwip' && (
            <div className="col-span-full pt-2 mt-1 border-t border-slate-200 space-y-2 min-w-0">
              <div className="flex items-center justify-between gap-2 min-w-0">
                <div className="text-[11.5px] font-semibold text-slate-900 truncate">
                  lwIP TCP Streaming Server (ENET0 EMIO)
                </div>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 shrink-0">
                  SOCKET_API
                </span>
              </div>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(165px,1fr))] gap-2">
                <Field label="IP Mode" size="small" className="min-w-0">
                  <Dropdown
                    size="small"
                    style={{ minWidth: 0, width: '100%' }}
                    value={String(node.config.ipMode || 'static') === 'dhcp' ? 'DHCP (fallback Static)' : 'Static IP'}
                    selectedOptions={[String(node.config.ipMode || 'static')]}
                    onOptionSelect={(_, d) => d.optionValue && updateField('ipMode', d.optionValue)}
                  >
                    <Option value="static">Static IP</Option>
                    <Option value="dhcp">DHCP (fallback Static)</Option>
                  </Dropdown>
                </Field>
                <Field label="TCP Server Port" size="small" className="min-w-0">
                  <Input
                    size="small"
                    type="number"
                    className="font-mono"
                    style={{ minWidth: 0, width: '100%' }}
                    value={String(node.config.tcpPort ?? 5001)}
                    onChange={(_, d) => {
                      const n = Number(d.value);
                      updateField('tcpPort', Number.isFinite(n) ? Math.max(1, Math.min(65535, Math.round(n))) : 5001);
                    }}
                  />
                </Field>
                <Field label="Static IP (EBAZ4205)" size="small" className="min-w-0">
                  <Input
                    size="small"
                    className="font-mono"
                    style={{ minWidth: 0, width: '100%' }}
                    value={String(node.config.staticIp || '192.168.1.110')}
                    onChange={(_, d) => updateField('staticIp', d.value.trim())}
                  />
                </Field>
                <Field label="Netmask" size="small" className="min-w-0">
                  <Input
                    size="small"
                    className="font-mono"
                    style={{ minWidth: 0, width: '100%' }}
                    value={String(node.config.netmask || '255.255.255.0')}
                    onChange={(_, d) => updateField('netmask', d.value.trim())}
                  />
                </Field>
                <Field label="Gateway" size="small" className="min-w-0">
                  <Input
                    size="small"
                    className="font-mono"
                    style={{ minWidth: 0, width: '100%' }}
                    value={String(node.config.gateway || '192.168.1.1')}
                    onChange={(_, d) => updateField('gateway', d.value.trim())}
                  />
                </Field>
              </div>
              <div className="text-[10.5px] font-mono text-slate-600 bg-slate-50 border border-slate-200 rounded px-2 py-1 break-words">
                Frame: 16B header (magic=&quot;ZFFT&quot;, seq, Fs, bins, flags) + N &times; uint16 FFT magnitude
              </div>
            </div>
          )}

          {/* Block Schematic Ports (Left = Inputs, Right = Outputs, Multiple Allowed) */}
          <div className="col-span-full pt-2 mt-1 border-t border-slate-200 space-y-2 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11.5px] font-semibold text-slate-900">
                  Block Ports (Left = In · Right = Out)
                </div>
                <div className="text-[10.5px] text-slate-500">
                  {leftPorts.length} input · {rightPorts.length} output (supports multiple)
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <Button
                  size="small"
                  appearance="outline"
                  icon={<Add16Regular />}
                  onClick={() => handleAddPort('left')}
                >
                  Input
                </Button>
                <Button
                  size="small"
                  appearance="outline"
                  icon={<Add16Regular />}
                  onClick={() => handleAddPort('right')}
                >
                  Output
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-[repeat(auto-fit,minmax(175px,1fr))] gap-2">
              {(['left', 'right'] as const).map((side) => {
                const list = side === 'left' ? leftPorts : rightPorts;
                return (
                  <div
                    key={side}
                    className="min-w-0 border border-slate-200 rounded bg-[#F8F9FB] divide-y divide-slate-100"
                  >
                    <div className="px-2 py-1 text-[10px] font-mono font-semibold uppercase text-slate-600 bg-slate-100/80">
                      {side === 'left' ? `Inputs (Left · ${list.length})` : `Outputs (Right · ${list.length})`}
                    </div>
                    {list.length === 0 ? (
                      <div className="px-2 py-1.5 text-[10.5px] text-slate-400">None</div>
                    ) : (
                      list.map((p) => (
                        <div key={p.id} className="flex items-center gap-1 px-1.5 py-1 bg-white">
                          <Input
                            size="small"
                            className="font-mono flex-1 min-w-0"
                            style={{ minWidth: 0 }}
                            value={p.label}
                            onChange={(_, d) => handleUpdatePort(p.id, { label: d.value })}
                          />
                          <select
                            value={p.signalType}
                            onChange={(e) =>
                              handleUpdatePort(p.id, { signalType: e.target.value as SignalType })
                            }
                            aria-label={`Signal type for ${p.label}`}
                            className="h-6 px-1 rounded border border-slate-200 bg-white text-[10px] font-mono text-slate-700"
                          >
                            <option value="axi_stream">AXIS</option>
                            <option value="axi_mm">AXIM</option>
                            <option value="clock">CLK</option>
                            <option value="irq">IRQ</option>
                            <option value="gpio">GPIO</option>
                            <option value="analog_lvds">IO</option>
                          </select>
                          <button
                            type="button"
                            disabled={node.pins.length <= 1}
                            onClick={() => handleRemovePort(p.id)}
                            title="Remove port"
                            className="text-slate-400 hover:text-red-600 disabled:opacity-30 shrink-0"
                          >
                            <Delete16Regular className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Real Hardware External Pinout Section */}
          <div className="col-span-2 pt-2 mt-1 border-t border-slate-200 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[11.5px] font-semibold text-slate-900">
                  External Physical Pinout (EBAZ4205)
                </div>
                <div className="text-[10.5px] text-slate-500">{pinSpec.hardwareSummary}</div>
              </div>
              {pinSpec.mode === 'pl_pins' && (
                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 shrink-0">
                  {pinSpec.slots.length} pins
                </span>
              )}
            </div>

            {pinSpec.mode === 'internal_only' && (
              <div className="space-y-1.5">
                <div className="px-2.5 py-2 rounded bg-[#F8F9FB] border border-slate-200 text-[11px] text-slate-600">
                  Internal Fabric / PS Software Module — No external FPGA package pins required.
                </div>
                {nodePins.length > 0 && (
                  <div className="space-y-1">
                    {nodePins.map((pm) => (
                      <div
                        key={`${pm.signalName}-${pm.ebazPin}`}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-emerald-50/70 border border-emerald-200 text-[11px]"
                      >
                        <span className="font-mono text-slate-800 truncate">{pm.signalName}</span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="font-mono font-semibold text-emerald-900 px-1.5 py-0.5 rounded bg-white border border-emerald-200">
                            {pm.ebazPin} ({pm.headerGroup})
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void onSaveNodePins(
                                node.id,
                                nodePins.filter((x) => x.ebazPin !== pm.ebazPin)
                              )
                            }
                            title="Remove optional status LED pin"
                            className="text-slate-400 hover:text-red-600"
                          >
                            <Delete16Regular className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {pinSpec.mode === 'ps_fixed_mio' && (
              <div className="border border-slate-200 rounded divide-y divide-slate-100 bg-[#F8F9FB]">
                {pinSpec.slots.map((slot) => (
                  <div
                    key={slot.slotKey}
                    className="flex items-center justify-between px-2.5 py-1 text-[11px]"
                  >
                    <span className="font-mono text-slate-800">{slot.label}</span>
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[9.5px] uppercase px-1 py-0.2 rounded bg-slate-200 text-slate-700">
                        {slot.direction}
                      </span>
                      <span className="font-mono font-semibold text-slate-900 px-1.5 py-0.5 rounded bg-white border border-slate-200">
                        {slot.defaultPin}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {pinSpec.mode === 'pl_optional_clock' && (
              <div className="px-2.5 py-2 rounded bg-[#F8F9FB] border border-slate-200 text-[11px] text-slate-700">
                {hasDedicatedClockGen ? (
                  <span>
                    Clocked internally via <span className="font-mono font-semibold">BUFG / PS7 FCLK0</span> (package pin <span className="font-mono">N18</span> is already driven by PL_XTAL_50MHz).
                  </span>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <span>CLK_IN1 (50MHz Onboard Crystal)</span>
                    <span className="font-mono font-semibold px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-900">
                      N18 · FIXED
                    </span>
                  </div>
                )}
              </div>
            )}

            {pinSpec.mode === 'pl_pins' && (
              <div className="space-y-2">
                {pinSpec.slots.some((s) => !s.fixedPin) && pinSpec.slots.length >= 2 && (
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[10.5px] text-slate-500">Quick Header Map:</span>
                    <div className="flex items-center gap-1">
                      {(['DATA1', 'DATA2', 'DATA3'] as const).map((hdr) => (
                        <Button
                          key={hdr}
                          size="small"
                          appearance="outline"
                          onClick={() => void handleMapToHeaderGroup(hdr)}
                        >
                          {hdr}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="border border-slate-200 rounded divide-y divide-slate-100 max-h-[260px] overflow-y-auto">
                  {pinSpec.slots.map((slot, idx) => {
                    const matched = findPinForSlot(nodePins, slot.slotKey, idx);
                    const assignedPin = slot.fixedPin
                      ? slot.defaultPin
                      : matched?.ebazPin || slot.defaultPin;
                    const collisionOwner = !slot.fixedPin
                      ? otherPinOwner.get(assignedPin.toUpperCase())
                      : undefined;
                    const dirBadge =
                      slot.direction === 'in'
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : slot.direction === 'out'
                        ? 'bg-blue-50 text-blue-800 border-blue-200'
                        : 'bg-amber-50 text-amber-800 border-amber-200';

                    return (
                      <div
                        key={slot.slotKey}
                        className="flex items-center justify-between gap-2 px-2 py-1 text-[11px] bg-white"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`font-mono text-[9px] uppercase px-1 rounded border shrink-0 ${dirBadge}`}
                            >
                              {slot.direction}
                            </span>
                            <span className="font-mono text-slate-900 truncate" title={slot.label}>
                              {slot.label}
                            </span>
                          </div>
                          {collisionOwner && (
                            <div className="text-[9.5px] text-amber-700 truncate">
                              Note: {assignedPin} currently mapped on {collisionOwner} (selecting reassigns)
                            </div>
                          )}
                        </div>

                        {slot.fixedPin ? (
                          <span className="font-mono text-[10.5px] font-semibold px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-800 shrink-0">
                            {assignedPin} · FIXED
                          </span>
                        ) : (
                          <div className="w-[155px] shrink-0">
                            <Dropdown
                              size="small"
                              style={{ minWidth: '150px', width: '100%' }}
                              value={assignedPin}
                              selectedOptions={[assignedPin]}
                              onOptionSelect={(_, d) => {
                                if (d.optionValue) {
                                  void handleSlotPinChange(slot.slotKey, d.optionValue);
                                }
                              }}
                            >
                              {assignablePlPins.map((opt) => {
                                const usedBy = otherPinOwner.get(opt.pin.toUpperCase());
                                return (
                                  <Option
                                    key={opt.pin}
                                    value={opt.pin}
                                    text={`${opt.pin} (${opt.headerGroup})`}
                                  >
                                    {opt.pin} · {opt.headerGroup}
                                    {usedBy ? ` [${usedBy}]` : ''}
                                  </Option>
                                );
                              })}
                            </Dropdown>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {pinSpec.mode === 'pl_variable_gpio' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10.5px] text-slate-600">
                    Active width: {effectiveGpioPins.length} / {pinSpec.maxCount || 8} bits (LVCMOS33)
                  </span>
                  <Button
                    size="small"
                    appearance="outline"
                    icon={<Add16Regular />}
                    disabled={effectiveGpioPins.length >= (pinSpec.maxCount || 8)}
                    onClick={() => void handleAddGpioPin()}
                  >
                    Add Pin
                  </Button>
                </div>

                <div className="border border-slate-200 rounded divide-y divide-slate-100">
                  {effectiveGpioPins.map((pm, idx) => (
                    <div
                      key={`${pm.signalName}-${idx}`}
                      className="flex items-center gap-1.5 px-2 py-1 text-[11px] bg-white"
                    >
                      <span className="font-mono text-[10.5px] font-semibold text-slate-700 w-[56px] shrink-0">
                        GPIO[{idx}]
                      </span>

                      <Dropdown
                        size="small"
                        style={{ minWidth: '72px', width: '74px' }}
                        value={pm.direction}
                        selectedOptions={[pm.direction]}
                        onOptionSelect={(_, d) => {
                          if (d.optionValue === 'in' || d.optionValue === 'out' || d.optionValue === 'inout') {
                            void handleGpioPinEdit(idx, { direction: d.optionValue });
                          }
                        }}
                      >
                        <Option value="in">IN</Option>
                        <Option value="out">OUT</Option>
                        <Option value="inout">IO</Option>
                      </Dropdown>

                      <div className="flex-1 min-w-0">
                        <Dropdown
                          size="small"
                          style={{ minWidth: '120px', width: '100%' }}
                          value={pm.ebazPin}
                          selectedOptions={[pm.ebazPin]}
                          onOptionSelect={(_, d) => {
                            if (d.optionValue) {
                              void handleGpioPinEdit(idx, { ebazPin: d.optionValue });
                            }
                          }}
                        >
                          {assignablePlPins.map((opt) => (
                            <Option
                              key={opt.pin}
                              value={opt.pin}
                              text={`${opt.pin} (${opt.headerGroup})`}
                            >
                              {opt.pin} · {opt.headerGroup}
                            </Option>
                          ))}
                        </Dropdown>
                      </div>

                      <button
                        type="button"
                        disabled={effectiveGpioPins.length <= (pinSpec.minCount || 1)}
                        onClick={() => void handleRemoveGpioPin(idx)}
                        title="Remove GPIO bit"
                        className="text-slate-400 hover:text-red-600 disabled:opacity-30 shrink-0"
                      >
                        <Delete16Regular className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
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
                    ? 'bg-[#F6EEB8] text-[#353004] border-[#CFB904] font-semibold'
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
                    ? 'bg-[#F6EEB8] text-[#353004] border-[#CFB904] font-semibold'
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

          <div className="px-2 py-1 rounded bg-[#FAF5D4] border border-[#E3D46C] text-[10.5px] text-[#353004] flex items-center gap-1.5">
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
