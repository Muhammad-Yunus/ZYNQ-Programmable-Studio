import { Dropdown, Field, Input, Option } from '@fluentui/react-components';
import { getBlockLibraryItem, getNodeDomain } from '../shared/blockTemplates';
import { ALL_ASSIGNABLE_EBAZ_PINS } from '../shared/ebaz4205Pins';
import type { HeaderGroup, PinMapping, SchematicNode } from '../shared/types';

interface PropertiesPanelProps {
  node: SchematicNode | null;
  pins: PinMapping[];
  projectId: number;
  onUpdateNode: (updated: SchematicNode) => void;
  onAssignNodePin: (mapping: PinMapping) => Promise<void>;
}

export default function PropertiesPanel({
  node,
  pins,
  projectId,
  onUpdateNode,
  onAssignNodePin,
}: PropertiesPanelProps) {
  if (!node) {
    return (
      <div className="p-4 text-[12px] text-slate-500">
        Select a block on the schematic canvas to inspect and edit its AXI addresses, DMA buffers, clock frequency, and EBAZ4205 pin assignments.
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

  return (
    <div className="p-3 space-y-3 bg-white">
      <div className="flex items-center justify-between border-b border-slate-100 pb-2">
        <div className="text-[12.5px] font-semibold text-slate-900">
          {node.label}{' '}
          <span className="font-mono text-[11px] font-normal text-slate-500">
            [{node.type}]
          </span>
        </div>
        <span className="text-[11px] text-emerald-700 font-medium">Auto-synced</span>
      </div>

      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#F8F9FB] border border-slate-200 text-[11px]">
        <span className="font-medium text-slate-700">
          {domain === 'pl'
            ? 'PL Fabric (Bitstream Dependency)'
            : 'PS Cortex-A9 (FreeRTOS Software Only · 0 PL LUTs)'}
        </span>
        <span className="font-mono text-[10.5px] text-slate-500 truncate">{vlnv}</span>
      </div>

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
    </div>
  );
}
