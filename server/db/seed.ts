import { eq } from 'drizzle-orm';
import { db } from './index';
import { buildRuns, pinMappings, projectGraphs, projects } from './schema';
import { getBlockLibraryItem, getNodeDomain } from '../../src/shared/blockTemplates';
import { PRESET_PROJECTS, getPresetByKey } from '../../src/shared/presetProjects';
import type { SchematicEdge, SchematicNode } from '../../src/shared/types';

export function buildTemplateGraph(template: string): {
  nodes: SchematicNode[];
  edges: SchematicEdge[];
  pins: Array<{
    nodeId: string;
    signalName: string;
    ebazPin: string;
    headerGroup: string;
    ioStandard: string;
    direction: 'in' | 'out' | 'inout';
  }>;
} {
  if (template === 'empty') {
    const nodes: SchematicNode[] = [
      {
        id: 'pl_xtal_1',
        type: 'clock_gen',
        domain: 'pl',
        vlnv: 'xilinx.com:ip:util_ds_buf:2.2',
        instanceName: 'Clock_1',
        label: 'PL_XTAL_50MHz',
        subtitle: 'Pin N18 - 50 MHz',
        category: 'clock',
        headerTone: 'blue',
        x: 96,
        y: 160,
        config: { clockFreqMhz: 50, pinAssignment: 'N18', ioStandard: 'LVCMOS33' },
        pins: [{ id: 'clk0', label: 'clk0', side: 'right', direction: 'out', signalType: 'clock' }],
      },
      {
        id: 'gpio_led_1',
        type: 'gpio_pin',
        domain: 'pl',
        vlnv: 'xilinx.com:ip:axi_gpio:2.0',
        instanceName: 'AXI_GPIO_LED',
        label: 'AXI_GPIO_LED',
        subtitle: 'Status LED Green (W13)',
        category: 'io',
        headerTone: 'green',
        x: 368,
        y: 160,
        config: { baseAddress: '0x41200000', pinAssignment: 'W13', ioStandard: 'LVCMOS33' },
        pins: [
          { id: 's_axi', label: 'clk/axi', side: 'left', direction: 'in', signalType: 'clock' },
          { id: 'gpio_io', label: 'led_out', side: 'right', direction: 'out', signalType: 'gpio' },
        ],
      },
    ];
    const edges: SchematicEdge[] = [
      {
        id: 'e_clk_led',
        source: 'pl_xtal_1',
        sourceHandle: 'clk0',
        target: 'gpio_led_1',
        targetHandle: 's_axi',
        signalType: 'clock',
      },
    ];
    return {
      nodes,
      edges,
      pins: [
        {
          nodeId: 'pl_xtal_1',
          signalName: 'PL_XTAL_50MHz',
          ebazPin: 'N18',
          headerGroup: 'PL_XTAL',
          ioStandard: 'LVCMOS33',
          direction: 'in',
        },
        {
          nodeId: 'gpio_led_1',
          signalName: 'LED_Green (Status)',
          ebazPin: 'W13',
          headerGroup: 'LED',
          ioStandard: 'LVCMOS33',
          direction: 'out',
        },
      ],
    };
  }

  // Backward compatibility alias for older 'custom_dma' key
  const resolvedKey = template === 'custom_dma' ? 'adc_fft' : template;
  const preset = getPresetByKey(resolvedKey);

  return {
    nodes: preset.nodes.map((n) => ({
      ...n,
      config: { ...n.config },
      pins: n.pins.map((p) => ({ ...p })),
    })),
    edges: preset.edges.map((e) => ({ ...e })),
    pins: preset.pins.map((p) => ({ ...p })),
  };
}

export async function seedDatabaseIfEmpty() {
  const existingProjects = db.select().from(projects).all();
  const existingByName = new Set(existingProjects.map((p) => p.name));

  // Normalize domain / vlnv on any existing project graphs and upgrade old cramped adc_fft_accel layout
  const adcPreset = getPresetByKey('adc_fft');
  const adcProjectRow = existingProjects.find((p) => p.name === 'adc_fft_accel');
  const existingGraphs = db.select().from(projectGraphs).all();
  for (const g of existingGraphs) {
    try {
      const nodes: SchematicNode[] = JSON.parse(g.nodesJson);
      let changed = false;
      let normalized = nodes.map((n) => {
        const lib = getBlockLibraryItem(n.type);
        const domain = getNodeDomain(n);
        const vlnv =
          (n.type === 'vga_sync' || n.type === 'csc_rgb_yuv' || n.type === 'viterbi_fec') && lib?.vlnv
            ? lib.vlnv
            : n.vlnv || lib?.vlnv;
        const nextConfig = { ...(n.config || {}) };
        let nodeChanged = n.domain !== domain || n.vlnv !== vlnv;

        if (
          (n.type === 'vga_sync' || n.type === 'csc_rgb_yuv' || n.type === 'viterbi_fec') &&
          !nextConfig.baseAddress &&
          lib?.defaultConfig?.baseAddress
        ) {
          nextConfig.baseAddress = lib.defaultConfig.baseAddress;
          nodeChanged = true;
        }
        if (nextConfig.baseAddress === '0x18000000') {
          nextConfig.baseAddress = '0x08000000';
          nodeChanged = true;
        }
        if (typeof nextConfig.dmaHeap === 'string' && nextConfig.dmaHeap.includes('0x18000000')) {
          nextConfig.dmaHeap = nextConfig.dmaHeap.replace(/0x18000000/g, '0x08000000');
          nodeChanged = true;
        }
        if (n.type === 'adc_capture' && nextConfig.ioStandard === 'LVDS_25') {
          nextConfig.ioStandard = 'LVCMOS33';
          nodeChanged = true;
        }
        const nextSubtitle =
          typeof n.subtitle === 'string' && n.subtitle.includes('0x18000000')
            ? n.subtitle.replace(/0x18000000/g, '0x08000000')
            : n.subtitle;
        if (nextSubtitle !== n.subtitle) nodeChanged = true;

        if (nodeChanged) {
          changed = true;
          return { ...n, domain, vlnv, subtitle: nextSubtitle, config: nextConfig };
        }
        return n;
      });
      if (adcProjectRow && g.projectId === adcProjectRow.id) {
        const hasOldCramped = normalized.some(
          (n) => n.id === 'adc_capture_ip' && n.x === 112 && n.y === 256
        );
        if (hasOldCramped) {
          const coordById = new Map(adcPreset.nodes.map((pn) => [pn.id, { x: pn.x, y: pn.y }]));
          normalized = normalized.map((n) => {
            const p = coordById.get(n.id);
            return p ? { ...n, x: p.x, y: p.y } : n;
          });
          changed = true;
        }
      }
      if (changed) {
        db.update(projectGraphs)
          .set({ nodesJson: JSON.stringify(normalized) })
          .where(eq(projectGraphs.id, g.id))
          .run();
      }
    } catch {
      // ignore invalid JSON
    }
  }

  const allPins = db.select().from(pinMappings).all();
  for (const pm of allPins) {
    if (pm.ioStandard === 'LVDS_25') {
      db.update(pinMappings).set({ ioStandard: 'LVCMOS33' }).where(eq(pinMappings.id, pm.id)).run();
    }
  }

  // Insert any missing preset projects out of the 20 presets
  const baseTimeMs = Date.now();
  PRESET_PROJECTS.forEach((preset, idx) => {
    if (existingByName.has(preset.name)) return;

    const stamp = new Date(baseTimeMs - idx * 60_000).toISOString();
    const inserted = db
      .insert(projects)
      .values({
        name: preset.name,
        description: preset.description,
        targetBoard: 'EBAZ4205_XC7Z010',
        osType: 'FreeRTOS',
        clockFreqMhz: preset.clockFreqMhz,
        sshHost: preset.sshHost,
        uartPort: preset.uartPort,
        toolchainMode: 'mock',
        status: preset.status,
        createdAt: stamp,
        updatedAt: stamp,
      })
      .returning()
      .get();

    db.insert(projectGraphs)
      .values({
        projectId: inserted.id,
        nodesJson: JSON.stringify(preset.nodes),
        edgesJson: JSON.stringify(preset.edges),
      })
      .run();

    for (const pin of preset.pins) {
      db.insert(pinMappings)
        .values({
          projectId: inserted.id,
          ...pin,
        })
        .run();
    }

    const plNodes = preset.nodes.filter((n) => getNodeDomain(n) === 'pl');
    const psNodes = preset.nodes.filter((n) => getNodeDomain(n) === 'ps');

    if (preset.status === 'deployed') {
      db.insert(buildRuns)
        .values({
          projectId: inserted.id,
          stage: 'flash_target',
          status: 'success',
          artifactPath: `build/${preset.name}.bit, build/ebaz_freertos.elf`,
          durationMs: 3840 + idx * 120,
          createdAt: stamp,
          logsText: [
            `[HOST PC] Target: EBAZ4205 (XC7Z010) • Operating System: FreeRTOS v10.4.3`,
            `[Vivado PL] Synthesized ${plNodes.length} PL bitstream IP cells: ${plNodes.map((n) => n.instanceName).join(', ')}`,
            `[Vitis PS] Compiled ${psNodes.length} PS FreeRTOS modules (0 PL LUTs): ${psNodes.map((n) => n.instanceName).join(', ') || 'FreeRTOS Kernel'}`,
            `[1/3] arm-none-eabi-gcc -mcpu=cortex-a9 -mfpu=neon -mfloat-abi=hard -O3 -c ${preset.name}.c -o build/${preset.name}.o`,
            `[2/3] Connecting to EBAZ4205 via SSH (${preset.sshHost}) and UART (${preset.uartPort})... Connected.`,
            `[3/3] Flashing ${preset.name}.bit -> FPGA Manager + ebaz_freertos.elf -> Cortex-A9 Core 0... Running.`,
          ].join('\n'),
        })
        .run();
    } else if (preset.status === 'bitstream_ready') {
      db.insert(buildRuns)
        .values({
          projectId: inserted.id,
          stage: 'vivado_bitstream',
          status: 'success',
          artifactPath: `build/${preset.name}.bit, build/${preset.name}.xsa`,
          durationMs: 16200 + idx * 150,
          createdAt: stamp,
          logsText: [
            `[Vivado 2023.2] Part: xc7z010clg400-1 (EBAZ4205)`,
            `[Vivado PL] Implemented ${plNodes.length} PL bitstream IP cells (${psNodes.length} PS software modules excluded from PL synth)`,
            `[Timing 38-91] WNS = +1.842 ns | TNS = 0.000 ns (All timing constraints met)`,
            `[Vivado 12-1818] write_bitstream completed -> build/${preset.name}.bit`,
          ].join('\n'),
        })
        .run();
    }
  });
}
