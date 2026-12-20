import { eq } from 'drizzle-orm';
import { db } from './index';
import { buildRuns, pinMappings, projectGraphs, projects } from './schema';
import { getBlockLibraryItem, getNodeDomain } from '../../src/shared/blockTemplates';
import { getExternalPinSpec } from '../../src/shared/ioPinSpecs';
import { PRESET_PROJECTS, getPresetByKey } from '../../src/shared/presetProjects';
import {
  autoArrangeSchematicNodes,
  hasCrampedOrOverlappingNodes,
  normalizeNodePinSides,
} from '../../src/shared/schematicLayout';
import { getDefaultToolchainMode } from '../toolchain/realToolchainRunner';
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
          signalName: 'GPIO_0',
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

  // Replace legacy seeded fake hardware-connected logs in existing databases
  const existingRuns = db.select().from(buildRuns).all();
  for (const run of existingRuns) {
    if (
      run.logsText &&
      (run.logsText.includes('... Connected.') ||
        run.logsText.includes('Cortex-A9 Core 0... Running.')) &&
      !run.logsText.includes('[MOCK JTAG]') &&
      !run.logsText.includes('[SEEDED PRESET]')
    ) {
      db.update(buildRuns)
        .set({
          logsText: [
            `[SEEDED PRESET] Historical demo build entry cleared (no physical EBAZ4205 was connected).`,
            `[INFO] Connect EBAZ4205 USB-UART via 'Serial Client' for real device logs, or run 'Build (C/C++ SDK)'.`,
          ].join('\n'),
        })
        .where(eq(buildRuns.id, run.id))
        .run();
    } else if (
      run.logsText &&
      run.logsText.includes('[Vivado 2023.2] Part: xc7z010clg400-1') &&
      run.logsText.includes('WNS = +1.842 ns') &&
      !run.logsText.includes('[HOST PC]')
    ) {
      db.update(buildRuns)
        .set({
          logsText: [
            `[SEEDED PRESET] Project initialized (no host Vivado synthesis run executed yet).`,
          ].join('\n'),
        })
        .where(eq(buildRuns.id, run.id))
        .run();
    }
  }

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
        if (n.type === 'adc_capture' && lib) {
          if (typeof nextConfig.pinAssignment === 'string' && /LVDS/i.test(nextConfig.pinAssignment)) {
            nextConfig.pinAssignment = lib.defaultConfig.pinAssignment;
            nodeChanged = true;
          }
        }
        let nextSubtitle =
          typeof n.subtitle === 'string' && n.subtitle.includes('0x18000000')
            ? n.subtitle.replace(/0x18000000/g, '0x08000000')
            : n.subtitle;
        if (
          lib &&
          typeof nextSubtitle === 'string' &&
          (/LVDS/i.test(nextSubtitle) || n.type === 'adc_capture' || n.type === 'dac_tx_lvds' || n.type === 'tdm_audio' || n.type === 'dvp_cam')
        ) {
          if (nextSubtitle !== lib.defaultSubtitle) {
            nextSubtitle = lib.defaultSubtitle;
            nodeChanged = true;
          }
        }
        let nextLabel = n.label;
        if (lib && n.type === 'adc_capture' && n.label !== lib.defaultLabel && /ADC/i.test(n.label)) {
          nextLabel = lib.defaultLabel;
          nodeChanged = true;
        }
        let nextPins = n.pins;
        if (lib && Array.isArray(n.pins)) {
          const defLabelById = new Map(lib.defaultPins.map((dp) => [dp.id, dp.label]));
          const pinsNeedSync = n.pins.some((p) => {
            const targetLabel = defLabelById.get(p.id);
            return Boolean(targetLabel && targetLabel !== p.label && (/LVDS|DDR|DAC|PDM|TDM|DVP|TMDS|I2S|PWM|GPIO/i.test(p.label) || n.type === 'adc_capture' || n.type === 'dac_tx_lvds' || n.type === 'tdm_audio' || n.type === 'dvp_cam' || n.type === 'pdm_mic' || n.type === 'adc_dual_ddr'));
          });
          if (pinsNeedSync) {
            nextPins = n.pins.map((p) => {
              const targetLabel = defLabelById.get(p.id);
              return targetLabel ? { ...p, label: targetLabel } : p;
            });
            nodeChanged = true;
          }
        }
        if (Array.isArray(nextPins)) {
          const alignedPins = normalizeNodePinSides(nextPins);
          if (alignedPins.some((p, i) => p.side !== nextPins[i]?.side)) {
            nextPins = alignedPins;
            nodeChanged = true;
          }
        }
        if (nextSubtitle !== n.subtitle) nodeChanged = true;

        if (nodeChanged) {
          changed = true;
          return { ...n, domain, vlnv, label: nextLabel, subtitle: nextSubtitle, config: nextConfig, pins: nextPins };
        }
        return n;
      });
      if (hasCrampedOrOverlappingNodes(normalized, 40)) {
        const edges: SchematicEdge[] = JSON.parse(g.edgesJson || '[]');
        normalized = autoArrangeSchematicNodes(normalized, edges);
        changed = true;
      }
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

  // Upgrade existing seeded preset projects whose stored pins predate full multi-pin hardware specs
  const presetByName = new Map(PRESET_PROJECTS.map((pr) => [pr.name, pr]));
  for (const proj of existingProjects) {
    const preset = presetByName.get(proj.name);
    if (!preset) continue;

    if (proj.description !== preset.description) {
      db.update(projects)
        .set({ description: preset.description })
        .where(eq(projects.id, proj.id))
        .run();
    }

    const graphRow = existingGraphs.find((g) => g.projectId === proj.id);
    const currentPins = db.select().from(pinMappings).where(eq(pinMappings.projectId, proj.id)).all();
    let needsPinUpgrade = false;

    // Check for duplicate physical pins or mismatched multi-pin I/O counts on preset nodes
    const seenPhys = new Set<string>();
    for (const pm of currentPins) {
      const up = pm.ebazPin.toUpperCase();
      if (seenPhys.has(up)) {
        needsPinUpgrade = true;
        break;
      }
      seenPhys.add(up);
    }

    if (!needsPinUpgrade && graphRow) {
      try {
        const graphNodes: SchematicNode[] = JSON.parse(graphRow.nodesJson);
        for (const gn of graphNodes) {
          const spec = getExternalPinSpec(gn.type);
          if (spec.mode === 'pl_pins' || spec.mode === 'ps_fixed_mio') {
            const mapped = currentPins.filter((p) => p.nodeId === gn.id);
            if (mapped.length < spec.slots.length) {
              needsPinUpgrade = true;
              break;
            }
          }
        }
      } catch {
        // ignore JSON parse error
      }
    }

    if (needsPinUpgrade) {
      db.delete(pinMappings).where(eq(pinMappings.projectId, proj.id)).run();
      for (const pin of preset.pins) {
        db.insert(pinMappings)
          .values({
            projectId: proj.id,
            ...pin,
          })
          .run();
      }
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
        toolchainMode: getDefaultToolchainMode(),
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
            `[SEEDED PRESET] Project '${preset.name}' initialized (${plNodes.length} PL IP blocks, ${psNodes.length} PS FreeRTOS modules).`,
            `[INFO] No physical EBAZ4205 hardware connected yet. Run 'Build (C/C++ SDK)' or connect USB-UART in 'Serial Client' for live output.`,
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
            `[SEEDED PRESET] Project '${preset.name}' initialized (${plNodes.length} PL IP blocks, ${psNodes.length} PS FreeRTOS modules).`,
            `[INFO] No host Vivado synthesis run executed yet.`,
          ].join('\n'),
        })
        .run();
    }
  });
}
