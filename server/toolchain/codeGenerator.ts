import { getBlockLibraryItem, getNodeDomain } from '../../src/shared/blockTemplates';
import type {
  CodegenBundle,
  PinMapping,
  ProjectRecord,
  SchematicEdge,
  SchematicNode,
} from '../../src/shared/types';
import {
  generateProjectVerilogFiles,
  getRtlModuleName,
  isCustomRtlBlock,
} from './verilogTemplates';

function sanitizeId(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^(\d)/, '_$1');
}

function getBdClkPin(node: SchematicNode): string {
  if (isCustomRtlBlock(node.type)) {
    return node.type === 'emio_gmii' ? '' : 'aclk';
  }
  switch (node.type) {
    case 'clock_gen':
    case 'clock_wiz':
    case 'proc_reset':
      return '';
    case 'dma_controller':
      return 'm_axi_s2mm_aclk';
    case 'axi_vdma':
      return 'm_axi_mm2s_aclk';
    case 'fifo_buffer':
      return 's_axis_aclk';
    case 'axi_interconnect':
      return 'aclk';
    case 'axi_iic':
    case 'axi_qspi':
    case 'axi_uartlite':
    case 'gpio_pin':
    case 'xadc_wiz':
      return 's_axi_aclk';
    case 'ila_probe':
      return 'clk';
    default:
      return 'aclk';
  }
}

function getBdResetPin(node: SchematicNode): string {
  if (isCustomRtlBlock(node.type)) {
    return node.type === 'emio_gmii' ? '' : 'aresetn';
  }
  switch (node.type) {
    case 'clock_gen':
    case 'clock_wiz':
    case 'proc_reset':
    case 'ila_probe':
      return '';
    case 'dma_controller':
    case 'axi_vdma':
      return 'axi_resetn';
    case 'fifo_buffer':
      return 's_axis_aresetn';
    case 'axi_interconnect':
      return 'aresetn';
    case 'axi_iic':
    case 'axi_qspi':
    case 'axi_uartlite':
    case 'gpio_pin':
    case 'xadc_wiz':
      return 's_axi_aresetn';
    default:
      return 'aresetn';
  }
}

function resolveBdEdgePins(
  node: SchematicNode,
  handleId: string,
  role: 'source' | 'target'
): { kind: 'intf' | 'net'; path: string } | null {
  const inst = sanitizeId(node.instanceName || node.label);

  if (isCustomRtlBlock(node.type)) {
    if (node.type === 'axi_pwm') {
      if (handleId === 'duty_in') return { kind: 'intf', path: `${inst}/S_AXI` };
      if (handleId === 'pwm_out') return { kind: 'net', path: `${inst}/pwm_out` };
    }
    if (node.type === 'hwh_core' && handleId === 's_axi') {
      return { kind: 'intf', path: `${inst}/S_AXI` };
    }
    if (node.type === 'hw_accel' && handleId === 'ap_irq') {
      return { kind: 'net', path: `${inst}/ap_irq` };
    }
    if (handleId === 'clk' || handleId === 'pclk') {
      return { kind: 'net', path: `${inst}/aclk` };
    }
    if (role === 'source') {
      return { kind: 'intf', path: `${inst}/M_AXIS` };
    }
    return { kind: 'intf', path: `${inst}/S_AXIS` };
  }

  switch (node.type) {
    case 'clock_gen':
      return { kind: 'net', path: `${inst}/BUFG_O` };
    case 'clock_wiz':
      if (handleId === 'clk_in') return { kind: 'net', path: `${inst}/clk_in1` };
      if (handleId === 'locked') return { kind: 'net', path: `${inst}/locked` };
      return { kind: 'net', path: `${inst}/clk_out1` };
    case 'proc_reset':
      if (handleId === 'slowest_clk') return { kind: 'net', path: `${inst}/slowest_sync_clk` };
      return { kind: 'net', path: `${inst}/peripheral_aresetn` };
    case 'dma_controller':
      if (handleId === 's_axis_s2mm') return { kind: 'intf', path: `${inst}/S_AXIS_S2MM` };
      if (handleId === 'm_axi_s2mm') return { kind: 'intf', path: `${inst}/M_AXI_S2MM` };
      if (handleId === 's2mm_introut') return { kind: 'net', path: `${inst}/s2mm_introut` };
      return null;
    case 'axi_vdma':
      if (handleId === 's_axis_s2mm') return { kind: 'intf', path: `${inst}/S_AXIS_S2MM` };
      if (handleId === 'm_axis_mm2s') return { kind: 'intf', path: `${inst}/M_AXIS_MM2S` };
      if (handleId === 'irq_out') return { kind: 'net', path: `${inst}/mm2s_introut` };
      return null;
    case 'fifo_buffer':
      return role === 'source'
        ? { kind: 'intf', path: `${inst}/M_AXIS` }
        : { kind: 'intf', path: `${inst}/S_AXIS` };
    case 'fir_filter':
      if (handleId === 'clk') return { kind: 'net', path: `${inst}/aclk` };
      if (handleId === 'reset') return { kind: 'net', path: `${inst}/aresetn` };
      return role === 'source'
        ? { kind: 'intf', path: `${inst}/M_AXIS_DATA` }
        : { kind: 'intf', path: `${inst}/S_AXIS_DATA` };
    case 'fft_pl_ip':
      if (handleId === 'event_irq') return { kind: 'net', path: `${inst}/event_frame_started` };
      return role === 'source'
        ? { kind: 'intf', path: `${inst}/M_AXIS_DATA` }
        : { kind: 'intf', path: `${inst}/S_AXIS_DATA` };
    case 'cic_decimator':
      return role === 'source'
        ? { kind: 'intf', path: `${inst}/M_AXIS_DATA` }
        : { kind: 'intf', path: `${inst}/S_AXIS_DATA` };
    case 'cordic_ip':
      return role === 'source'
        ? { kind: 'intf', path: `${inst}/M_AXIS_DOUT` }
        : { kind: 'intf', path: `${inst}/S_AXIS_PHASE` };
    case 'signal_source':
      if (handleId === 'clk') return { kind: 'net', path: `${inst}/aclk` };
      return { kind: 'intf', path: `${inst}/M_AXIS_DATA` };
    case 'complex_mult':
      if (handleId === 's_axis_a') return { kind: 'intf', path: `${inst}/S_AXIS_A` };
      if (handleId === 's_axis_b') return { kind: 'intf', path: `${inst}/S_AXIS_B` };
      return { kind: 'intf', path: `${inst}/M_AXIS_DOUT` };
    case 'axi_interconnect':
      return role === 'source'
        ? { kind: 'intf', path: `${inst}/M00_AXI` }
        : { kind: 'intf', path: `${inst}/S00_AXI` };
    case 'ila_probe':
      if (handleId === 'clk') return { kind: 'net', path: `${inst}/clk` };
      return { kind: 'net', path: `${inst}/probe0` };
    case 'xadc_wiz':
      if (handleId === 'alarm') return { kind: 'net', path: `${inst}/ip2intc_irpt` };
      return { kind: 'intf', path: `${inst}/M_AXIS` };
    case 'axi_iic':
      if (handleId === 'iic_irq') return { kind: 'net', path: `${inst}/iic2intc_irpt` };
      if (handleId === 'clk') return { kind: 'net', path: `${inst}/s_axi_aclk` };
      return { kind: 'intf', path: `${inst}/IIC` };
    case 'axi_qspi':
      if (handleId === 'clk') return { kind: 'net', path: `${inst}/ext_spi_clk` };
      return { kind: 'intf', path: `${inst}/SPI_0` };
    case 'axi_uartlite':
      if (handleId === 'clk') return { kind: 'net', path: `${inst}/s_axi_aclk` };
      return { kind: 'intf', path: `${inst}/UART` };
    default:
      return null;
  }
}

function renderPlCellTcl(node: SchematicNode, clkFreqMhz: number): string {
  const inst = sanitizeId(node.instanceName || node.label);
  const vlnv = node.vlnv || getBlockLibraryItem(node.type)?.vlnv || 'xilinx.com:ip:axi_gpio:2.0';
  const cfg = node.config || {};
  const rtlMod = getRtlModuleName(node.type);

  if (rtlMod) {
    return `# [PL Custom RTL] ${node.label} -> rtl/${rtlMod}.v (${vlnv})
create_bd_cell -type module -reference ${rtlMod} ${inst}`;
  }

  switch (node.type) {
    case 'clock_gen':
      return `# [PL] Clock Input Buffer (${node.label} @ ${cfg.pinAssignment || 'N18'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list CONFIG.C_BUF_TYPE {BUFG}] [get_bd_cells ${inst}]`;

    case 'clock_wiz':
      return `# [PL] MMCM / PLL Clock Wizard (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.PRIM_IN_FREQ {${clkFreqMhz}.000} \\
  CONFIG.CLKOUT1_REQUESTED_OUT_FREQ {${Number(cfg.clockFreqMhz || 125)}.000} \\
  CONFIG.RESET_TYPE {ACTIVE_LOW} \\
] [get_bd_cells ${inst}]`;

    case 'proc_reset':
      return `# [PL] Processor System Reset (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}`;

    case 'dma_controller':
      return `# [PL] AXI DMA (${node.label} @ ${cfg.baseAddress || '0x40400000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.c_include_sg {0} \\
  CONFIG.c_sg_include_stscntrl_strm {0} \\
  CONFIG.c_include_mm2s {0} \\
  CONFIG.c_include_s2mm {1} \\
  CONFIG.c_s2mm_burst_size {${Number(cfg.burstLength || 16)}} \\
] [get_bd_cells ${inst}]`;

    case 'axi_vdma':
      return `# [PL] AXI Video DMA (${node.label} @ ${cfg.baseAddress || '0x43000000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.c_num_fstores {3} \\
  CONFIG.c_include_mm2s {1} \\
  CONFIG.c_include_s2mm {1} \\
  CONFIG.c_mm2s_max_burst_length {${Number(cfg.burstLength || 32)}} \\
] [get_bd_cells ${inst}]`;

    case 'fifo_buffer':
      return `# [PL] AXI-Stream Data FIFO (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.FIFO_DEPTH {${cfg.bufferSize || '4096'}} \\
  CONFIG.TDATA_NUM_BYTES {4} \\
] [get_bd_cells ${inst}]`;

    case 'fir_filter':
      return `# [PL] FIR Compiler Accelerator (${node.label}, ${cfg.taps || 128}-tap)
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.CoefficientSource {Vector} \\
  CONFIG.Number_Paths {1} \\
  CONFIG.Sample_Frequency {${clkFreqMhz}} \\
  CONFIG.Clock_Frequency {${Number(cfg.clockFreqMhz || 100)}} \\
] [get_bd_cells ${inst}]`;

    case 'fft_pl_ip':
      return `# [PL] Xilinx Pipelined FFT (${node.label}, ${cfg.fftSize || 2048}-pt)
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.transform_length {${Number(cfg.fftSize || 2048)}} \\
  CONFIG.implementation_options {pipelined_streaming_io} \\
] [get_bd_cells ${inst}]`;

    case 'cic_decimator':
      return `# [PL] CIC Compiler Decimator (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.Filter_Type {Decimation} \\
  CONFIG.Number_Of_Stages {5} \\
  CONFIG.Fixed_Or_Initial_Rate {64} \\
] [get_bd_cells ${inst}]`;

    case 'axi_iic':
      return `# [PL] AXI IIC Master (${node.label} @ ${cfg.baseAddress || '0x41600000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list CONFIG.IIC_FREQ_KHZ {400}] [get_bd_cells ${inst}]`;

    case 'axi_qspi':
      return `# [PL] AXI Quad SPI (${node.label} @ ${cfg.baseAddress || '0x41E00000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list CONFIG.C_SCK_RATIO {4} CONFIG.C_USE_STARTUP {0}] [get_bd_cells ${inst}]`;

    case 'axi_uartlite':
      return `# [PL] AXI UARTLite (${node.label} @ ${cfg.baseAddress || '0x42C00000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list CONFIG.C_BAUDRATE {921600} CONFIG.C_DATA_BITS {8}] [get_bd_cells ${inst}]`;

    case 'gpio_pin':
      return `# [PL] AXI GPIO (${node.label} @ ${cfg.baseAddress || '0x41200000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list CONFIG.C_GPIO_WIDTH {8}] [get_bd_cells ${inst}]`;

    case 'xadc_wiz':
      return `# [PL] Zynq XADC Wizard (${node.label} @ ${cfg.baseAddress || '0x43C2C000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list CONFIG.ENABLE_TEMP_BUS {true} CONFIG.OT_ALARM {true}] [get_bd_cells ${inst}]`;

    case 'ila_probe':
      return `# [PL] Integrated Logic Analyzer (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list CONFIG.C_DATA_DEPTH {${cfg.bufferSize || '4096'}} CONFIG.C_NUM_OF_PROBES {2}] [get_bd_cells ${inst}]`;

    default:
      return `# [PL] Bitstream IP Core (${node.label}${cfg.baseAddress ? ` @ ${cfg.baseAddress}` : ''})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}`;
  }
}

export function generateVivadoTcl(
  project: ProjectRecord,
  nodes: SchematicNode[],
  edges: SchematicEdge[],
  pins: PinMapping[] = []
): string {
  const projSafe = sanitizeId(project.name);
  const plNodes = nodes.filter((n) => getNodeDomain(n) === 'pl');
  const psNodes = nodes.filter((n) => getNodeDomain(n) === 'ps');
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  const rtlFiles = generateProjectVerilogFiles(nodes);
  const clkNode = nodes.find((n) => n.type === 'clock_gen');
  const clkMhz = Number(clkNode?.config?.clockFreqMhz ?? project.clockFreqMhz) || 50;
  const plFreqHz = clkMhz * 1_000_000;

  const dmaNode = plNodes.find((n) => n.type === 'dma_controller');
  const vdmaNode = plNodes.find((n) => n.type === 'axi_vdma');
  const hasEmioGmii = plNodes.some((n) => n.type === 'emio_gmii');
  const hasSdPs = psNodes.some((n) => n.type === 'ps_sd_fatfs');
  const hasRtcI2cPs = psNodes.some((n) => n.type === 'ps_mio_i2c');
  const hasHpDma = Boolean(dmaNode || vdmaNode);

  const rtlAddCommands =
    rtlFiles.length > 0
      ? rtlFiles.map((f) => `add_files -norecurse ./rtl/${f.filename}`).join('\n') +
        '\nupdate_compile_order -fileset sources_1'
      : '# (Only built-in Xilinx catalog IP cores required)';

  const plIpTcl = plNodes
    .filter((n) => n.type !== 'proc_reset')
    .map((n) => renderPlCellTcl(n, clkMhz))
    .join('\n\n');

  const psSummaryComments =
    psNodes.length > 0
      ? psNodes
          .map(
            (n) =>
              `#   - [PS Software] ${n.label} (${n.instanceName}) -> ${n.vlnv || getBlockLibraryItem(n.type)?.vlnv || 'ps7:freertos'}`
          )
          .join('\n')
      : '#   - (No standalone PS task nodes placed; default FreeRTOS kernel active)';

  // Auto clock & reset distribution to all PL cells
  const clkResetLines: string[] = [];
  for (const plNode of plNodes) {
    if (plNode.type === 'proc_reset') continue;
    const inst = sanitizeId(plNode.instanceName || plNode.label);
    const clkPin = getBdClkPin(plNode);
    const rstPin = getBdResetPin(plNode);
    if (clkPin) {
      clkResetLines.push(
        `connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins ${inst}/${clkPin}]`
      );
    }
    if (rstPin) {
      clkResetLines.push(
        `connect_bd_net [get_bd_pins rst_ps7_0_${clkMhz}M/peripheral_aresetn] [get_bd_pins ${inst}/${rstPin}]`
      );
    }
  }

  // Dynamic PL-to-PL & PL-to-PS schematic edge wiring
  const dynamicWireLines: string[] = [];
  const emittedWires = new Set<string>();
  const irqSources: string[] = [];

  for (const e of edges) {
    const src = nodeMap.get(e.source);
    const tgt = nodeMap.get(e.target);
    if (!src || !tgt) continue;

    const srcDomain = getNodeDomain(src);
    const tgtDomain = getNodeDomain(tgt);
    if (srcDomain === 'ps' && tgtDomain === 'ps') continue;

    // PL -> PS DMA / Memory Sink maps to Zynq S_AXI_HP0
    if (srcDomain === 'pl' && tgtDomain === 'ps') {
      const sPin = resolveBdEdgePins(src, e.sourceHandle, 'source');
      if (e.signalType === 'irq' && sPin?.kind === 'net') {
        irqSources.push(`[get_bd_pins ${sPin.path}]`);
      } else if (sPin?.kind === 'intf' && (src.type === 'dma_controller' || src.type === 'axi_vdma')) {
        const cmd = `connect_bd_intf_net [get_bd_intf_pins ${sPin.path}] [get_bd_intf_pins processing_system7_0/S_AXI_HP0]`;
        if (!emittedWires.has(cmd)) {
          emittedWires.add(cmd);
          dynamicWireLines.push(cmd);
        }
      }
      continue;
    }

    if (srcDomain !== 'pl' || tgtDomain !== 'pl') continue;

    const sPin = resolveBdEdgePins(src, e.sourceHandle, 'source');
    const tPin = resolveBdEdgePins(tgt, e.targetHandle, 'target');
    if (!sPin || !tPin) continue;

    if (sPin.kind === 'intf' && tPin.kind === 'intf') {
      const cmd = `connect_bd_intf_net [get_bd_intf_pins ${sPin.path}] [get_bd_intf_pins ${tPin.path}]`;
      if (!emittedWires.has(cmd)) {
        emittedWires.add(cmd);
        dynamicWireLines.push(cmd);
      }
    } else if (sPin.kind === 'net' && tPin.kind === 'net') {
      const cmd = `connect_bd_net [get_bd_pins ${sPin.path}] [get_bd_pins ${tPin.path}]`;
      if (!emittedWires.has(cmd)) {
        emittedWires.add(cmd);
        dynamicWireLines.push(cmd);
      }
    }
  }

  // IRQ aggregation via xlconcat or direct IRQ_F2P
  if (irqSources.length === 1) {
    dynamicWireLines.push(
      `connect_bd_net ${irqSources[0]} [get_bd_pins processing_system7_0/IRQ_F2P]`
    );
  } else if (irqSources.length > 1) {
    dynamicWireLines.push(
      `create_bd_cell -type ip -vlnv xilinx.com:ip:xlconcat:2.1 xlconcat_irq`,
      `set_property CONFIG.NUM_PORTS {${irqSources.length}} [get_bd_cells xlconcat_irq]`,
      ...irqSources.map((srcPath, i) => `connect_bd_net ${srcPath} [get_bd_pins xlconcat_irq/In${i}]`),
      `connect_bd_net [get_bd_pins xlconcat_irq/dout] [get_bd_pins processing_system7_0/IRQ_F2P]`
    );
  }

  // External BD ports matching ebaz4205.xdc constraints
  const extPortLines: string[] = [];
  const emittedPorts = new Set<string>();
  for (const pin of pins) {
    if (pin.headerGroup === 'SD' || pin.headerGroup === 'EMIO_ETH') continue;
    const portName = sanitizeId(pin.signalName).toLowerCase();
    if (emittedPorts.has(portName)) continue;
    emittedPorts.add(portName);
    const dir = pin.direction === 'in' ? 'I' : pin.direction === 'inout' ? 'IO' : 'O';
    extPortLines.push(`create_bd_port -dir ${dir} ${portName}`);
  }

  if (hasEmioGmii) {
    const gmiiInst = sanitizeId(
      plNodes.find((n) => n.type === 'emio_gmii')?.instanceName || 'EBAZ_EMIO_GMII_1'
    );
    extPortLines.push(
      `# Wire PS7 ENET0 EMIO GMII to EBAZ4205 IP101GA PHY bridge (${gmiiInst})`,
      `connect_bd_net [get_bd_pins processing_system7_0/ENET0_GMII_TX_EN] [get_bd_pins ${gmiiInst}/enet0_gmii_tx_en]`,
      `connect_bd_net [get_bd_pins processing_system7_0/ENET0_GMII_TXD] [get_bd_pins ${gmiiInst}/enet0_gmii_txd]`,
      `connect_bd_net [get_bd_pins processing_system7_0/ENET0_GMII_TX_CLK] [get_bd_pins ${gmiiInst}/enet0_gmii_tx_clk]`,
      `connect_bd_net [get_bd_pins processing_system7_0/ENET0_GMII_RX_CLK] [get_bd_pins ${gmiiInst}/enet0_gmii_rx_clk]`,
      `connect_bd_net [get_bd_pins processing_system7_0/ENET0_GMII_RX_DV] [get_bd_pins ${gmiiInst}/enet0_gmii_rx_dv]`,
      `connect_bd_net [get_bd_pins processing_system7_0/ENET0_GMII_RXD] [get_bd_pins ${gmiiInst}/enet0_gmii_rxd]`,
      `create_bd_port -dir I phy_tx_clk`,
      `create_bd_port -dir I phy_rx_clk`,
      `create_bd_port -dir I phy_rx_dv`,
      `create_bd_port -dir I -from 3 -to 0 phy_rxd`,
      `create_bd_port -dir O phy_tx_en`,
      `create_bd_port -dir O -from 3 -to 0 phy_txd`,
      `connect_bd_net [get_bd_ports phy_tx_clk] [get_bd_pins ${gmiiInst}/phy_tx_clk]`,
      `connect_bd_net [get_bd_ports phy_rx_clk] [get_bd_pins ${gmiiInst}/phy_rx_clk]`,
      `connect_bd_net [get_bd_ports phy_rx_dv] [get_bd_pins ${gmiiInst}/phy_rx_dv]`,
      `connect_bd_net [get_bd_ports phy_rxd] [get_bd_pins ${gmiiInst}/phy_rxd]`,
      `connect_bd_net [get_bd_ports phy_tx_en] [get_bd_pins ${gmiiInst}/phy_tx_en]`,
      `connect_bd_net [get_bd_ports phy_txd] [get_bd_pins ${gmiiInst}/phy_txd]`,
      `make_bd_intf_pins_external [get_bd_intf_pins processing_system7_0/MDIO_ETHERNET_0]`
    );
  }

  const axiBaseNodes = plNodes.filter((n) => Boolean(n.config?.baseAddress));
  const addressAssignments = axiBaseNodes
    .map((n) => {
      const inst = sanitizeId(n.instanceName || n.label);
      return `catch { set_property offset ${n.config.baseAddress} [get_bd_addr_segs {processing_system7_0/Data/SEG_${inst}_Reg}] }`;
    })
    .join('\n');

  return `# ==============================================================================
# ZYNQ Programmable Studio — Vivado Block Design TCL Script (Real Build Ready)
# Project: ${project.name}
# Target:  EBAZ4205 (xc7z010clg400-1) | OS: ${project.osType}
# Domain Split: ${plNodes.length} PL Cells (${rtlFiles.length} Custom RTL) | ${psNodes.length} PS Modules
# ==============================================================================

set proj_name "${projSafe}"
set part_name "xc7z010clg400-1"

create_project $proj_name ./vivado_proj -part $part_name -force

# 0. Import Synthesizable Verilog RTL Sources for Custom PL Modules
${rtlAddCommands}

create_bd_design "design_1"

# 1. Zynq-7000 Processing System (EBAZ4205 DDR3 + MIO + EMIO Ethernet)
create_bd_cell -type ip -vlnv xilinx.com:ip:processing_system7:5.5 processing_system7_0
set_property -dict [list \\
  CONFIG.PCW_FPGA0_PERIPHERAL_FREQMHZ {${Math.round(plFreqHz / 1_000_000)}} \\
  CONFIG.PCW_USE_S_AXI_HP0 {${hasHpDma ? 1 : 0}} \\
  CONFIG.PCW_USE_FABRIC_INTERRUPT {1} \\
  CONFIG.PCW_IRQ_F2P_INTR {1} \\
  CONFIG.PCW_EN_ENET0 {1} \\
  CONFIG.PCW_ENET0_PERIPHERAL_ENABLE {1} \\
  CONFIG.PCW_ENET0_ENET0_IO {EMIO} \\
  CONFIG.PCW_SD0_PERIPHERAL_ENABLE {${hasSdPs ? 1 : 1}} \\
  CONFIG.PCW_SD0_SD0_IO {MIO 40 .. 45} \\
  CONFIG.PCW_I2C0_PERIPHERAL_ENABLE {${hasRtcI2cPs ? 1 : 0}} \\
  CONFIG.PCW_I2C0_I2C0_IO {MIO 26 .. 27} \\
  CONFIG.PCW_UART1_PERIPHERAL_ENABLE {1} \\
  CONFIG.PCW_UART1_UART1_IO {MIO 24 .. 25} \\
  CONFIG.PCW_UIPARAM_DDR_PARTNO {MT41K128M16JT-125} \\
] [get_bd_cells processing_system7_0]

# 2. AXI Interconnects & Processor System Reset
create_bd_cell -type ip -vlnv xilinx.com:ip:proc_sys_reset:5.0 rst_ps7_0_${clkMhz}M
create_bd_cell -type ip -vlnv xilinx.com:ip:axi_interconnect:2.1 ps7_0_axi_periph
set_property CONFIG.NUM_MI {${Math.max(2, axiBaseNodes.length)}} [get_bd_cells ps7_0_axi_periph]

# 3. PL Bitstream IP Blocks & Custom Verilog RTL Modules (${plNodes.length} PL cells)
${plIpTcl || '# No custom PL IP cells configured'}

# 4. PS-Only Nodes (Implemented in FreeRTOS Firmware — 0 PL LUTs / Excluded from Bitstream)
${psSummaryComments}

# 5. Clock, Reset & Dynamic Schematic Net Wiring (${edges.length} schematic nets)
connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins processing_system7_0/M_AXI_GP0_ACLK]
${hasHpDma ? 'connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins processing_system7_0/S_AXI_HP0_ACLK]' : '# S_AXI_HP0 idle (no PL DMA engine active)'}
connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins rst_ps7_0_${clkMhz}M/slowest_sync_clk]
connect_bd_net [get_bd_pins processing_system7_0/FCLK_RESET0_N] [get_bd_pins rst_ps7_0_${clkMhz}M/ext_reset_in]
${clkResetLines.join('\n')}
${dynamicWireLines.join('\n')}

# 6. External Top-Level Ports for ebaz4205.xdc Pin Mapping
${extPortLines.join('\n') || '# No external custom ports declared'}

# 7. Memory-Mapped AXI Base Address Assignments (${axiBaseNodes.length} PL peripherals)
assign_bd_address
${addressAssignments || '# All PL IP cores are AXI-Stream / non-MMIO'}

# 8. Constraints, HDL Wrapper, Bitstream & XSA Export
add_files -fileset constrs_1 -norecurse ./ebaz4205.xdc
make_wrapper -files [get_files ./vivado_proj/$proj_name.srcs/sources_1/bd/design_1/design_1.bd] -top
add_files -norecurse ./vivado_proj/$proj_name.gen/sources_1/bd/design_1/hdl/design_1_wrapper.v
update_compile_order -fileset sources_1

validate_bd_design
save_bd_design

launch_runs synth_1 -jobs 4
wait_on_run synth_1
launch_runs impl_1 -to_step write_bitstream -jobs 4
wait_on_run impl_1

file mkdir ./build
file copy -force ./vivado_proj/$proj_name.runs/impl_1/design_1_wrapper.bit ./build/${projSafe}.bit
write_hw_platform -fixed -include_bit -force -file ./build/${projSafe}.xsa
puts "ZYNQ Programmable Studio: Bitstream ./build/${projSafe}.bit and XSA exported successfully."
`;
}

export function generateXdc(
  pins: PinMapping[],
  project: ProjectRecord,
  nodes: SchematicNode[] = []
): string {
  const hasEmioGmii = nodes.some((n) => n.type === 'emio_gmii');
  const lines: string[] = [
    `# ==============================================================================`,
    `# ZYNQ Programmable Studio — EBAZ4205 (XC7Z010-CLG400) Physical Pin Constraints`,
    `# Project: ${project.name} | Clock: ${project.clockFreqMhz} MHz`,
    `# ==============================================================================`,
    ``,
  ];

  const hasXtal = pins.some((p) => p.ebazPin === 'N18');
  if (hasXtal) {
    const periodNs = (1000 / (project.clockFreqMhz || 50)).toFixed(3);
    lines.push(
      `# Onboard PL 50MHz Oscillator (N18)`,
      `create_clock -period ${periodNs} -name pl_xtal_clk [get_ports {pl_xtal_50mhz*}]`,
      ``
    );
  }

  for (const pin of pins) {
    if (pin.headerGroup === 'SD' || pin.headerGroup === 'EMIO_ETH') continue;
    const portName = sanitizeId(pin.signalName).toLowerCase();
    lines.push(
      `# ${pin.headerGroup} (${pin.direction.toUpperCase()}) -> ${pin.signalName}`,
      `set_property PACKAGE_PIN ${pin.ebazPin} [get_ports {${portName}}]`,
      `set_property IOSTANDARD ${pin.ioStandard || 'LVCMOS33'} [get_ports {${portName}}]`,
      ``
    );
  }

  if (hasEmioGmii) {
    lines.push(
      `# EBAZ4205 Onboard IP101GA Ethernet PHY (ENET0 EMIO -> PL IO)`,
      `set_property PACKAGE_PIN U14 [get_ports {phy_rx_clk}]`,
      `set_property PACKAGE_PIN U15 [get_ports {phy_tx_clk}]`,
      `set_property PACKAGE_PIN W16 [get_ports {phy_rx_dv}]`,
      `set_property PACKAGE_PIN W19 [get_ports {phy_tx_en}]`,
      `set_property PACKAGE_PIN Y16 [get_ports {phy_rxd[0]}]`,
      `set_property PACKAGE_PIN V16 [get_ports {phy_rxd[1]}]`,
      `set_property PACKAGE_PIN V17 [get_ports {phy_rxd[2]}]`,
      `set_property PACKAGE_PIN Y17 [get_ports {phy_rxd[3]}]`,
      `set_property PACKAGE_PIN W18 [get_ports {phy_txd[0]}]`,
      `set_property PACKAGE_PIN Y18 [get_ports {phy_txd[1]}]`,
      `set_property PACKAGE_PIN V18 [get_ports {phy_txd[2]}]`,
      `set_property PACKAGE_PIN Y19 [get_ports {phy_txd[3]}]`,
      `set_property PACKAGE_PIN W15 [get_ports {MDIO_ETHERNET_0_0_mdc}]`,
      `set_property PACKAGE_PIN Y14 [get_ports {MDIO_ETHERNET_0_0_mdio_io}]`,
      `set_property IOSTANDARD LVCMOS33 [get_ports {phy_* MDIO_ETHERNET_0_0_*}]`,
      ``
    );
  }

  if (pins.length === 0 && !hasEmioGmii) {
    lines.push(`# No external PL pin mappings defined yet.`);
  }

  return lines.join('\n');
}

export function generateFreeRtosC(
  project: ProjectRecord,
  nodes: SchematicNode[],
  pins: PinMapping[]
): string {
  const plNodes = nodes.filter((n) => getNodeDomain(n) === 'pl');
  const psNodes = nodes.filter((n) => getNodeDomain(n) === 'ps');

  const dmaNode = plNodes.find((n) => n.type === 'dma_controller');
  const vdmaNode = plNodes.find((n) => n.type === 'axi_vdma');
  const bufNode = psNodes.find((n) => n.type === 'memory_cma' || n.type === 'ps_framebuf');
  const fftNode = psNodes.find((n) => n.type === 'fft_dsp');
  const firNode = plNodes.find((n) => n.type === 'fir_filter');
  const clkNode = nodes.find((n) => n.type === 'clock_gen');

  const hasI2cPl = plNodes.some((n) => n.type === 'axi_iic');
  const hasSpiPl = plNodes.some((n) => n.type === 'axi_qspi');
  const hasUartPl = plNodes.some((n) => n.type === 'axi_uartlite');
  const hasGpioPl = plNodes.some((n) => n.type === 'gpio_pin' || n.type === 'axi_pwm');
  const hasXadc = plNodes.some((n) => n.type === 'xadc_wiz');
  const hasEth = plNodes.some((n) => n.type === 'emio_gmii') || psNodes.some((n) => n.type === 'ps_lwip');
  const hasSd = psNodes.some((n) => n.type === 'ps_sd_fatfs');
  const hasRtc = psNodes.some((n) => n.type === 'ps_mio_i2c');

  const dmaBase = dmaNode?.config?.baseAddress || vdmaNode?.config?.baseAddress || '0x40400000';
  const cmaBase = bufNode?.config?.baseAddress || fftNode?.config?.dmaHeap || '0x18000000';
  const fftSize = Number(fftNode?.config?.fftSize || 1024);
  const bufferSize = Number(dmaNode?.config?.bufferSize || bufNode?.config?.bufferSize || 65536);
  const burstLen = Number(dmaNode?.config?.burstLength || 16);
  const firTaps = Number(firNode?.config?.taps || 128);
  const clkMhz = Number(clkNode?.config?.clockFreqMhz ?? project.clockFreqMhz) || 50;

  const extraHeaders = [
    dmaNode ? '#include "xaxidma.h"' : '',
    vdmaNode ? '#include "xaxivdma.h"' : '',
    hasI2cPl ? '#include "xiic.h"' : '',
    hasRtc ? '#include "xiicps.h"' : '',
    hasSpiPl ? '#include "xspi.h"' : '',
    hasUartPl ? '#include "xuartlite.h"' : '',
    hasGpioPl ? '#include "xgpio.h"' : '',
    hasXadc ? '#include "xadcps.h"' : '',
    hasEth ? '#include "lwip/tcp.h"' : '',
    hasSd ? '#include "ff.h" // FatFs SDIO0' : '',
  ]
    .filter(Boolean)
    .join('\n');

  const plBaseDefines = plNodes
    .filter((n) => Boolean(n.config?.baseAddress))
    .map((n) => {
      const defName = `${sanitizeId(n.instanceName).toUpperCase()}_BASEADDR`;
      return `#define ${defName.padEnd(26, ' ')} ${n.config.baseAddress}U // PL Bitstream IP (${n.type})`;
    })
    .join('\n');

  const psTaskComments = psNodes
    .map((n) => ` *   [PS FreeRTOS] ${n.label} (${n.instanceName}) -> ${n.subtitle?.replace(/\n/g, ' ') || n.type}`)
    .join('\n');

  const activePinsComment = pins
    .map((p) => `${p.ebazPin} (${p.signalName}, ${p.ioStandard})`)
    .join(', ');

  return `// ${project.name}.c — Self-Contained FreeRTOS Firmware for EBAZ4205 (Zynq-7010)
// Active Pins: ${activePinsComment || 'Default MIO/PL_XTAL'}
// Architecture: ${plNodes.length} PL Bitstream IP/RTL blocks | ${psNodes.length} PS Cortex-A9 Tasks
/*
${psTaskComments || ' *   [PS FreeRTOS] Default Cortex-A9 Scheduler'}
 */
#include <math.h>
#include <stdint.h>
#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "xparameters.h"
#include "xil_cache.h"
#include "xil_mmu.h"
#include "xscugic.h"
${extraHeaders ? extraHeaders + '\n' : ''}
#define DMA_BASE_ADDR              ${dmaBase}U
#define CMA_MEM_BASE               ${cmaBase}U
#define DMA_BUF_BYTES              ${bufferSize}U
#define DMA_BURST_LEN              ${burstLen}
#define FIR_NUM_TAPS               ${firTaps}
#define FFT_SIZE                   ${fftSize}
#define PL_CLOCK_MHZ               ${clkMhz}
${plBaseDefines}

#ifndef M_PI
#define M_PI 3.14159265358979323846f
#endif

TaskHandle_t xMainWorkerHandle = NULL;
volatile uint32_t ulIrqCount = 0;

/* Self-contained Radix-2 Cooley-Tukey Complex FFT (compiled with Cortex-A9 NEON FPU) */
static void vRadix2ComplexFftMag(const int16_t *iq_src, float *mag_out, uint32_t n) {
    static float re[FFT_SIZE];
    static float im[FFT_SIZE];

    for (uint32_t i = 0; i < n; i++) {
        re[i] = (float)iq_src[2U * i] / 32768.0f;
        im[i] = (float)iq_src[2U * i + 1U] / 32768.0f;
    }

    for (uint32_t i = 1, j = 0; i < n; i++) {
        uint32_t bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
            float tr = re[i]; re[i] = re[j]; re[j] = tr;
            float ti = im[i]; im[i] = im[j]; im[j] = ti;
        }
    }

    for (uint32_t len = 2; len <= n; len <<= 1) {
        float ang = -2.0f * (float)M_PI / (float)len;
        float wlen_r = cosf(ang), wlen_i = sinf(ang);
        for (uint32_t i = 0; i < n; i += len) {
            float wr = 1.0f, wi = 0.0f;
            for (uint32_t j = 0; j < (len >> 1); j++) {
                uint32_t u = i + j;
                uint32_t v = u + (len >> 1);
                float vr = re[v] * wr - im[v] * wi;
                float vi = re[v] * wi + im[v] * wr;
                re[v] = re[u] - vr; im[v] = im[u] - vi;
                re[u] += vr;      im[u] += vi;
                float nxt_r = wr * wlen_r - wi * wlen_i;
                wi = wr * wlen_i + wi * wlen_r;
                wr = nxt_r;
            }
        }
    }

    for (uint32_t i = 0; i < n; i++) {
        mag_out[i] = sqrtf(re[i] * re[i] + im[i] * im[i]);
    }
}

void vPL_IRQ_F2P_Handler(void *CallbackRef) {
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    (void)CallbackRef;
    ulIrqCount++;
    vTaskNotifyGiveFromISR(xMainWorkerHandle, &xHigherPriorityTaskWoken);
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}

void vZynqFlow_WorkerTask(void *pvParameters) {
    static float work_buf[FFT_SIZE];
    (void)pvParameters;

    while (1) {
        ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(50));
        Xil_DCacheInvalidateRange(CMA_MEM_BASE, DMA_BUF_BYTES);
        ${
          fftNode
            ? `vRadix2ComplexFftMag((const int16_t *)CMA_MEM_BASE, work_buf, FFT_SIZE);`
            : `/* PS processing loop over ${psNodes.length} software module(s) */
        memcpy(work_buf, (const void *)CMA_MEM_BASE, sizeof(work_buf));`
        }
        ${hasSd ? '/* Flush active capture frame to MicroSD FatFs (MIO40..45) */' : ''}
        ${hasEth ? '/* Dispatch frame telemetry via lwIP EMIO GMII Ethernet */' : ''}
    }
}

void vSetupHardware(void) {
    // Clock: ${clkMhz} MHz | PL Cells: ${plNodes.map((n) => n.instanceName).join(', ') || 'None'}
    Xil_SetTlbAttributes(CMA_MEM_BASE, 0x14de2); // Non-cacheable Shareable DDR3 CMA pool
    ${hasI2cPl ? '// Init PL AXI IIC Master @ 400kHz' : ''}
    ${hasSpiPl ? '// Init PL AXI Quad-SPI Master @ 25MHz' : ''}
    ${hasUartPl ? '// Init PL AXI UARTLite @ 921600bps' : ''}
    ${vdmaNode ? '// Configure AXI VDMA triple framebuffer pointers' : ''}
}

int main(void) {
    vSetupHardware();
    xTaskCreate(vZynqFlow_WorkerTask, "${sanitizeId(project.name)}_Task", 2048, NULL, 3, &xMainWorkerHandle);
    vTaskStartScheduler();
    for (;;);
}
`;
}

export function generateVitisTcl(project: ProjectRecord): string {
  const projSafe = sanitizeId(project.name);
  return `# ==============================================================================
# ZYNQ Programmable Studio — Vitis / XSCT FreeRTOS + BOOT.BIN Build Script
# Project: ${project.name} | Board: EBAZ4205 (ps7_cortexa9_0)
# ==============================================================================

set proj_name "${projSafe}"
file mkdir ./vitis_ws
file mkdir ./build

setws ./vitis_ws
platform create -name "ebaz4205_hw" -hw "./build/${projSafe}.xsa" -proc ps7_cortexa9_0 -os freertos10_xilinx -out ./vitis_ws
platform active "ebaz4205_hw"

domain active "freertos10_xilinx_domain"
bsp setlib -name lwip211
bsp setlib -name xilffs
bsp config stdin "ps7_uart_1"
bsp config stdout "ps7_uart_1"
platform generate

app create -name "${projSafe}_app" -platform "ebaz4205_hw" -domain "freertos10_xilinx_domain" -template {Empty Application(C)}
importsources -name "${projSafe}_app" -path "./src/${projSafe}.c"
app config -name "${projSafe}_app" -set compiler-optimization {Optimize most (-O3)}
app config -name "${projSafe}_app" -set libraries m
app config -name "${projSafe}_app" build-config release
app build -name "${projSafe}_app"

file copy -force "./vitis_ws/${projSafe}_app/Release/${projSafe}_app.elf" "./build/ebaz_freertos.elf"
catch { file copy -force "./vitis_ws/ebaz4205_hw/export/ebaz4205_hw/sw/ebaz4205_hw/boot/fsbl.elf" "./build/fsbl.elf" }

# Generate bootgen BIF for microSD / NAND BOOT.BIN
set bif_fp [open "./build/boot.bif" w]
puts $bif_fp "the_ROM_image:"
puts $bif_fp "{"
puts $bif_fp "  \[bootloader\] ./build/fsbl.elf"
puts $bif_fp "  ./build/${projSafe}.bit"
puts $bif_fp "  ./build/ebaz_freertos.elf"
puts $bif_fp "}"
close $bif_fp

puts "ZYNQ Programmable Studio: ELF built at ./build/ebaz_freertos.elf"
`;
}

export function generateFlashJtagTcl(project: ProjectRecord): string {
  const projSafe = sanitizeId(project.name);
  return `# ==============================================================================
# ZYNQ Programmable Studio — XSCT JTAG Hardware Deployment Script (EBAZ4205 FreeRTOS)
# Usage: xsct flash_jtag.tcl
# ==============================================================================

connect
targets -set -filter {name =~ "APU*"}
rst -system
after 300

# 1. Program PL Bitstream (${projSafe}.bit)
fpga -file ./build/${projSafe}.bit

# 2. Initialize Zynq-7010 PS DDR3, MIO & Clocks
targets -set -filter {name =~ "ARM*#0"}
rst -processor
source ./vitis_ws/ebaz4205_hw/export/ebaz4205_hw/hw/ps7_init.tcl
ps7_init
ps7_post_config

# 3. Load & Run FreeRTOS Firmware on Cortex-A9 Core 0
dow ./build/ebaz_freertos.elf
con
puts "ZYNQ Programmable Studio: EBAZ4205 PL programmed and FreeRTOS running via JTAG."
`;
}

export function generateMakefile(project: ProjectRecord): string {
  const projSafe = sanitizeId(project.name);
  return `# ZYNQ Programmable Studio — Cross-Compile Makefile (EBAZ4205 Cortex-A9 NEON)
CC      = arm-none-eabi-gcc
LD      = arm-none-eabi-gcc
SIZE    = arm-none-eabi-size
TARGET  = build/ebaz_freertos.elf

CFLAGS  = -mcpu=cortex-a9 -mfpu=neon -mfloat-abi=hard -O3 -Wall -g \\
          -I./bsp/ps7_cortexa9_0/include -DFREERTOS_ZYNQ7010
LDFLAGS = -mcpu=cortex-a9 -mfpu=neon -mfloat-abi=hard -Wl,-T -Wl,lscript.ld -lm

SRCS    = src/${projSafe}.c
OBJS    = build/${projSafe}.o

all: \$(TARGET)

build/${projSafe}.o: src/${projSafe}.c
\t@mkdir -p build
\t\$(CC) \$(CFLAGS) -c \$< -o \$@

\$(TARGET): \$(OBJS)
\t\$(LD) \$(LDFLAGS) \$^ -o \$@
\t\$(SIZE) \$@

bootbin: build/boot.bif
\tbootgen -arch zynq -image build/boot.bif -o build/BOOT.BIN -w

flash-jtag:
\txsct flash_jtag.tcl

flash-ssh: \$(TARGET)
\tscp build/${projSafe}.bit root@${project.sshHost}:/lib/firmware/
\tscp \$(TARGET) root@${project.sshHost}:/tmp/ebaz_freertos.elf
\tssh root@${project.sshHost} "echo ${projSafe}.bit > /sys/class/fpga_manager/fpga0/firmware"
`;
}

export function generateAllCode(
  project: ProjectRecord,
  nodes: SchematicNode[],
  edges: SchematicEdge[],
  pins: PinMapping[]
): CodegenBundle {
  const projSafe = sanitizeId(project.name);
  return {
    cFilename: `${projSafe}.c`,
    cCode: generateFreeRtosC(project, nodes, pins),
    vivadoTcl: generateVivadoTcl(project, nodes, edges, pins),
    xdc: generateXdc(pins, project, nodes),
    vitisTcl: generateVitisTcl(project),
    flashJtagTcl: generateFlashJtagTcl(project),
    makefile: generateMakefile(project),
    verilogFiles: generateProjectVerilogFiles(nodes),
  };
}
