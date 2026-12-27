import { getBlockLibraryItem, getNodeDomain } from '../../src/shared/blockTemplates';
import { findPinForSlot } from '../../src/shared/ioPinSpecs';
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
  hasCustomRtlAxiLite,
  isCustomRtlBlock,
} from './verilogTemplates';
import { generateDriverAndBundleCollection } from './driverGenerator';

function sanitizeId(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^(\d)/, '_$1');
}

function clampPow2(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  let p = 1;
  while (p * 2 <= clamped) p *= 2;
  return p >= min ? p : fallback;
}

function extractSafeCmaHex(raw: unknown, fallback = '0x08000000'): string {
  if (typeof raw === 'string') {
    const m = raw.match(/0x[0-9a-fA-F]+/);
    if (m) {
      const val = parseInt(m[0], 16);
      if (Number.isFinite(val) && val >= 0x00100000 && val <= 0x0f800000) {
        return m[0];
      }
    }
  }
  return fallback;
}

// Verified EBAZ4205 (xc7z010clg400-1) Bank 34/35 3.3V spare PL pins (DATA1, DATA2, DATA3, LEDs)
// Excludes N18 (50MHz XTAL) and all ENET0 EMIO PHY pins (U14,U15,W15,W16,W18,W19,Y14,Y16..Y19,V16..V18)
const EBAZ_SPARE_PL_PINS = [
  // DATA1 (J3)
  'A20', 'H16', 'B19', 'B20', 'C20', 'H17', 'D20', 'D18', 'H18', 'D19',
  'F20', 'E19', 'F19', 'K17', 'G20', 'J18', 'G19', 'H20', 'J19', 'K18',
  // DATA2 (J5)
  'K19', 'L16', 'L19', 'M18', 'M19', 'M20', 'N17', 'P18',
  // DATA3 (J6)
  'V20', 'U20', 'P19', 'R18', 'R19', 'T20', 'U19', 'P20', 'T19', 'N20',
  // Onboard LEDs
  'W13', 'W14',
  // Extra verified Bank 34/35 xc7z010clg400 PL pads if a large multi-bus design exceeds header pins
  'E17', 'E18', 'F16', 'F17', 'G17', 'G18', 'J20', 'L17', 'L20', 'M17',
  'R16', 'R17', 'T16', 'T17', 'U17',
];

const EMIO_ETH_RESERVED_PINS = new Set([
  'U14', 'U15', 'W16', 'W19', 'Y16', 'V16', 'V17', 'Y17',
  'W18', 'Y18', 'V18', 'Y19', 'W15', 'Y14', 'U18', 'N18',
]);

function getBdClkPins(node: SchematicNode): string[] {
  if (isCustomRtlBlock(node.type)) {
    return node.type === 'emio_gmii' ? [] : ['aclk'];
  }
  switch (node.type) {
    case 'clock_gen':
    case 'clock_wiz':
    case 'proc_reset':
    case 'axi_interconnect':
      return [];
    case 'dma_controller':
      return ['s_axi_lite_aclk', 'm_axi_s2mm_aclk'];
    case 'axi_vdma':
      return [
        's_axi_lite_aclk',
        'm_axi_mm2s_aclk',
        'm_axi_s2mm_aclk',
        'm_axis_mm2s_aclk',
        's_axis_s2mm_aclk',
      ];
    case 'fifo_buffer':
      return ['s_axis_aclk'];
    case 'axi_iic':
    case 'axi_uartlite':
    case 'gpio_pin':
      return ['s_axi_aclk'];
    case 'axi_qspi':
      return ['s_axi_aclk', 'ext_spi_clk'];
    case 'xadc_wiz':
      return ['s_axi_aclk', 'm_axis_aclk'];
    case 'i2s_rx':
      return ['s_axi_ctrl_aclk', 'm_axis_aud_aclk', 'aud_mclk'];
    case 'i2s_tx':
      return ['s_axi_ctrl_aclk', 's_axis_aud_aclk', 'aud_mclk'];
    case 'ila_probe':
      return ['clk'];
    default:
      return ['aclk'];
  }
}

function getBdResetPins(node: SchematicNode): string[] {
  if (isCustomRtlBlock(node.type)) {
    return node.type === 'emio_gmii' ? [] : ['aresetn'];
  }
  switch (node.type) {
    case 'clock_gen':
    case 'clock_wiz':
    case 'proc_reset':
    case 'ila_probe':
    case 'axi_interconnect':
      return [];
    case 'dma_controller':
    case 'axi_vdma':
      return ['axi_resetn'];
    case 'fifo_buffer':
      return ['s_axis_aresetn'];
    case 'axi_iic':
    case 'axi_qspi':
    case 'axi_uartlite':
    case 'gpio_pin':
    case 'xadc_wiz':
      return ['s_axi_aresetn', 'm_axis_resetn'];
    case 'i2s_rx':
      return ['s_axi_ctrl_aresetn', 'm_axis_aud_aresetn'];
    case 'i2s_tx':
      return ['s_axi_ctrl_aresetn', 's_axis_aud_aresetn'];
    default:
      return ['aresetn'];
  }
}

function resolveBdEdgePins(
  node: SchematicNode,
  handleId: string,
  role: 'source' | 'target',
  ilaUseAxi = true
): { kind: 'intf' | 'net'; path: string } | null {
  const inst = sanitizeId(node.instanceName || node.label);

  if (isCustomRtlBlock(node.type)) {
    if (node.type === 'emio_gmii') return null;
    if (node.type === 'axi_pwm') {
      if (handleId === 'duty_in') return { kind: 'intf', path: `${inst}/S_AXI` };
      if (handleId === 'pwm_out') return { kind: 'net', path: `${inst}/pwm_out` };
      return null;
    }
    if (node.type === 'dac_tx_lvds' && (role === 'source' || handleId === 'dac_out')) return null;
    if (node.type === 'hdmi_tx' && (role === 'source' || handleId === 'tmds_out')) return null;
    if (
      (node.type === 'adc_capture' ||
        node.type === 'adc_dual_ddr' ||
        node.type === 'pdm_mic' ||
        node.type === 'tdm_audio' ||
        node.type === 'dvp_cam') &&
      role === 'target' &&
      handleId !== 'clk' &&
      handleId !== 'pclk'
    ) {
      return null;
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
        : { kind: 'intf', path: `${inst}/S_AXIS_CARTESIAN` };
    case 'signal_source':
      if (handleId === 'clk') return { kind: 'net', path: `${inst}/aclk` };
      return role === 'source' ? { kind: 'intf', path: `${inst}/M_AXIS_DATA` } : null;
    case 'complex_mult':
      if (handleId === 's_axis_a') return { kind: 'intf', path: `${inst}/S_AXIS_A` };
      if (handleId === 's_axis_b') return { kind: 'intf', path: `${inst}/S_AXIS_B` };
      return { kind: 'intf', path: `${inst}/M_AXIS_DOUT` };
    case 'i2s_rx':
      if (handleId === 'clk') return { kind: 'net', path: `${inst}/aud_mclk` };
      return role === 'source' ? { kind: 'intf', path: `${inst}/M_AXIS_AUD` } : null;
    case 'i2s_tx':
      if (handleId === 's_axis') return { kind: 'intf', path: `${inst}/S_AXIS_AUD` };
      return null;
    case 'ila_probe':
      if (handleId === 'clk') return { kind: 'net', path: `${inst}/clk` };
      return ilaUseAxi
        ? { kind: 'intf', path: `${inst}/SLOT_0_AXIS` }
        : { kind: 'net', path: `${inst}/probe0` };
    case 'xadc_wiz':
      if (handleId === 'alarm') return { kind: 'net', path: `${inst}/ip2intc_irpt` };
      return role === 'source' ? { kind: 'intf', path: `${inst}/M_AXIS` } : null;
    case 'axi_iic':
      if (handleId === 'iic_irq') return { kind: 'net', path: `${inst}/iic2intc_irpt` };
      if (handleId === 'clk') return { kind: 'net', path: `${inst}/s_axi_aclk` };
      return null; // IIC connects exclusively to external pins; MMIO control goes via GP0 S_AXI
    case 'axi_qspi':
      if (handleId === 'clk') return { kind: 'net', path: `${inst}/ext_spi_clk` };
      return null; // SPI_0 connects exclusively to external pins; MMIO control goes via GP0 S_AXI
    case 'axi_uartlite':
      if (handleId === 'clk') return { kind: 'net', path: `${inst}/s_axi_aclk` };
      return null; // UART connects exclusively to external pins; MMIO control goes via GP0 S_AXI
    case 'gpio_pin':
      if (handleId === 's_axi') return { kind: 'net', path: `${inst}/s_axi_aclk` };
      return null; // GPIO connects exclusively to external pins
    default:
      return null;
  }
}

interface ExternalPortPlan {
  tclLines: string[];
  xdcLines: string[];
  wiredClkNets: Set<string>;
}

function buildExternalPortAndXdcPlan(
  project: ProjectRecord,
  nodes: SchematicNode[],
  pins: PinMapping[],
  ps7FclkMhz: number
): ExternalPortPlan {
  const plNodes = nodes.filter((n) => getNodeDomain(n) === 'pl');
  const tclLines: string[] = [];
  const xdcLines: string[] = [
    `# ==============================================================================`,
    `# ZYNQ Programmable Studio — EBAZ4205 (XC7Z010-CLG400) Physical Pin Constraints`,
    `# Project: ${project.name} | PS7 FCLK0: ${ps7FclkMhz} MHz`,
    `# ==============================================================================`,
    ``,
  ];

  const usedPhysicalPins = new Set<string>(['N18']);
  const hasEmioGmii = plNodes.some((n) => n.type === 'emio_gmii');
  if (hasEmioGmii) {
    EMIO_ETH_RESERVED_PINS.forEach((p) => usedPhysicalPins.add(p));
  }

  // Reserve pins explicitly assigned by user for real PL cells first
  const plNodeIds = new Set(plNodes.map((n) => n.id));
  for (const pm of pins) {
    if (pm.headerGroup === 'SD' || pm.headerGroup === 'EMIO_ETH') continue;
    const pinUpper = pm.ebazPin.toUpperCase();
    if (/^MIO/i.test(pinUpper)) continue;
    if (plNodeIds.has(pm.nodeId) && !EMIO_ETH_RESERVED_PINS.has(pinUpper)) {
      usedPhysicalPins.add(pinUpper);
    }
  }

  const allocPin = (preferred?: string): string => {
    const cleanPref = preferred?.toUpperCase().trim();
    if (
      cleanPref &&
      !/^MIO/i.test(cleanPref) &&
      !EMIO_ETH_RESERVED_PINS.has(cleanPref) &&
      !usedPhysicalPins.has(cleanPref)
    ) {
      usedPhysicalPins.add(cleanPref);
      return cleanPref;
    }
    for (const cand of EBAZ_SPARE_PL_PINS) {
      if (!usedPhysicalPins.has(cand)) {
        usedPhysicalPins.add(cand);
        return cand;
      }
    }
    throw new Error(
      `EBAZ4205 PL I/O pin budget exhausted (all ${EBAZ_SPARE_PL_PINS.length} spare Bank 34/35 pins are assigned). Reduce external PL bus width or reuse headers.`
    );
  };

  const constrainScalarPort = (portName: string, ebazPin: string, comment?: string) => {
    if (comment) xdcLines.push(`# ${comment}`);
    xdcLines.push(
      `set_property PACKAGE_PIN ${ebazPin} [get_ports {${portName}}]`,
      `set_property IOSTANDARD LVCMOS33 [get_ports {${portName}}]`,
      ``
    );
  };

  const emittedPortNames = new Set<string>();
  const registerScalarPort = (
    rawName: string,
    dir: 'I' | 'O' | 'IO',
    physPin: string,
    connectToPin: string | null,
    opts?: { isClock?: boolean; clockMhz?: number; comment?: string; constantVal?: number }
  ): string => {
    let portName = sanitizeId(rawName).toLowerCase();
    while (emittedPortNames.has(portName)) {
      portName = `${portName}_ext`;
    }
    emittedPortNames.add(portName);
    tclLines.push(`create_bd_port -dir ${dir}${opts?.isClock ? ' -type clk' : ''} ${portName}`);
    if (connectToPin) {
      tclLines.push(`connect_bd_net [get_bd_ports ${portName}] [get_bd_pins ${connectToPin}]`);
    } else if (dir === 'O' && opts?.constantVal !== undefined) {
      const tieInst = `tie_${portName}`;
      tclLines.push(
        `create_bd_cell -type ip -vlnv xilinx.com:ip:xlconstant:1.1 ${tieInst}`,
        `set_property -dict [list CONFIG.CONST_WIDTH {1} CONFIG.CONST_VAL {${opts.constantVal}}] [get_bd_cells ${tieInst}]`,
        `connect_bd_net [get_bd_pins ${tieInst}/dout] [get_bd_ports ${portName}]`
      );
    }

    if (opts?.comment) xdcLines.push(`# ${opts.comment}`);
    xdcLines.push(
      `set_property PACKAGE_PIN ${physPin} [get_ports {${portName}}]`,
      `set_property IOSTANDARD LVCMOS33 [get_ports {${portName}}]`
    );
    if (opts?.isClock) {
      const mhz = opts.clockMhz || 50;
      const periodNs = (1000 / mhz).toFixed(3);
      xdcLines.push(`create_clock -period ${periodNs} -name ${portName}_clk [get_ports {${portName}}]`);
    }
    xdcLines.push(``);
    return portName;
  };

  const wiredClkNets = new Set<string>();
  const clkGenNode = plNodes.find((n) => n.type === 'clock_gen');
  const clkWizNodes = plNodes.filter((n) => n.type === 'clock_wiz');
  const n18Pin = pins.find((p) => p.ebazPin.toUpperCase() === 'N18');

  // 1. Onboard 50 MHz Crystal (N18) -> clock_gen and/or first clock_wiz
  if (clkGenNode || (clkWizNodes.length > 0 && n18Pin)) {
    const portName = n18Pin ? sanitizeId(n18Pin.signalName).toLowerCase() : 'pl_clk_n18';
    emittedPortNames.add(portName);
    tclLines.push(`create_bd_port -dir I -type clk ${portName}`);
    xdcLines.push(
      `# Onboard PL 50MHz Oscillator (Pin N18)`,
      `set_property PACKAGE_PIN N18 [get_ports {${portName}}]`,
      `set_property IOSTANDARD LVCMOS33 [get_ports {${portName}}]`,
      `create_clock -period 20.000 -name pl_xtal_50m [get_ports {${portName}}]`,
      ``
    );

    if (clkGenNode) {
      const inst = sanitizeId(clkGenNode.instanceName || clkGenNode.label);
      tclLines.push(`connect_bd_net [get_bd_ports ${portName}] [get_bd_pins ${inst}/BUFG_I]`);
      wiredClkNets.add(`${inst}/BUFG_I`);
    }
    if (!clkGenNode && clkWizNodes.length > 0) {
      const wizInst = sanitizeId(clkWizNodes[0].instanceName || clkWizNodes[0].label);
      tclLines.push(`connect_bd_net [get_bd_ports ${portName}] [get_bd_pins ${wizInst}/clk_in1]`);
      wiredClkNets.add(`${wizInst}/clk_in1`);
    }
  }

  // Helper to return user-mapped physical pins attached to a specific nodeId
  const pinsForNode = (nodeId: string, dirFilter?: 'in' | 'out' | 'inout'): PinMapping[] =>
    pins.filter(
      (p) =>
        p.nodeId === nodeId &&
        p.headerGroup !== 'SD' &&
        p.headerGroup !== 'EMIO_ETH' &&
        p.ebazPin.toUpperCase() !== 'N18' &&
        !/^MIO/i.test(p.ebazPin) &&
        (!dirFilter || p.direction === dirFilter)
    );

  // Release any reserved user pins for PL nodes right as we assign them deterministically
  const claimUserNodePin = (pm: PinMapping | undefined, fallbackHint?: string): string => {
    if (pm) {
      const pUp = pm.ebazPin.toUpperCase().trim();
      if (!EMIO_ETH_RESERVED_PINS.has(pUp) && !/^MIO/i.test(pUp)) {
        usedPhysicalPins.add(pUp);
        return pUp;
      }
    }
    return allocPin(fallbackHint);
  };

  // 2. Wire every PL cell that exposes external FPGA pins
  let emioGmiiWired = false;
  for (const node of plNodes) {
    const inst = sanitizeId(node.instanceName || node.label);
    const nodePins = pinsForNode(node.id);
    const slug = inst.toLowerCase();

    switch (node.type) {
      case 'adc_capture': {
        const dataPort = `${slug}_adc_d`;
        tclLines.push(
          `create_bd_port -dir I -from 11 -to 0 ${dataPort}`,
          `connect_bd_net [get_bd_ports ${dataPort}] [get_bd_pins ${inst}/adc_d]`
        );
        const adcDataDefaults = ['F19', 'F20', 'H18', 'D20', 'H17', 'C20', 'B19', 'A20', 'K17', 'E19', 'D19', 'D18'];
        for (let b = 0; b < 12; b++) {
          const slotPin = findPinForSlot(nodePins, `ADC_D${b}`, b);
          const phys = claimUserNodePin(slotPin, adcDataDefaults[b]);
          constrainScalarPort(
            `${dataPort}[${b}]`,
            phys,
            b === 0 ? `${inst} AD9226 12-bit Parallel CMOS ADC (D[11:0], ADC_CLK, OTR)` : undefined
          );
        }
        const clkPin = findPinForSlot(nodePins, 'ADC_CLK', 12);
        registerScalarPort(
          `${slug}_adc_clk`,
          'O',
          claimUserNodePin(clkPin, 'B20'),
          `${inst}/adc_clk`,
          { comment: `${inst} AD9226 Sample Clock Output (ODDR)` }
        );
        const otrPin = findPinForSlot(nodePins, 'ADC_OTR', 13);
        registerScalarPort(
          `${slug}_adc_otr`,
          'I',
          claimUserNodePin(otrPin, 'H16'),
          `${inst}/adc_otr`,
          { comment: `${inst} AD9226 Out-of-Range (OTR) Overflow Input` }
        );
        break;
      }

      case 'adc_dual_ddr': {
        const portName = `${slug}_ddr_in`;
        tclLines.push(
          `create_bd_port -dir I -from 13 -to 0 ${portName}`,
          `connect_bd_net [get_bd_ports ${portName}] [get_bd_pins ${inst}/ddr_in]`
        );
        const ddrDefaults = ['F19', 'F20', 'H18', 'D20', 'H17', 'C20', 'B19', 'A20', 'K17', 'E19', 'D19', 'D18', 'B20', 'H16'];
        for (let b = 0; b < 14; b++) {
          const slotPin = findPinForSlot(nodePins, `DDR_D${b}`, b);
          const phys = claimUserNodePin(slotPin, ddrDefaults[b]);
          constrainScalarPort(`${portName}[${b}]`, phys, b === 0 ? `${inst} 14-bit DDR ADC Bus` : undefined);
        }
        const clkPin = findPinForSlot(nodePins, 'ADC_CLK', 14);
        registerScalarPort(
          `${slug}_adc_clk`,
          'O',
          claimUserNodePin(clkPin, 'U20'),
          `${inst}/adc_clk`,
          { comment: `${inst} DDR ADC Sample Clock Output (ODDR)` }
        );
        break;
      }

      case 'dac_tx_lvds': {
        const portName = `${slug}_dac_out`;
        tclLines.push(
          `create_bd_port -dir O -from 13 -to 0 ${portName}`,
          `connect_bd_net [get_bd_ports ${portName}] [get_bd_pins ${inst}/dac_out]`
        );
        const dacDefaults = ['M20', 'M18', 'L16', 'K19', 'K18', 'J19', 'G19', 'G20', 'L17', 'L20', 'L19', 'J20', 'H20', 'J18'];
        for (let b = 0; b < 14; b++) {
          const slotPin = findPinForSlot(nodePins, `DAC_D${b}`, b);
          const phys = claimUserNodePin(slotPin, dacDefaults[b]);
          constrainScalarPort(`${portName}[${b}]`, phys, b === 0 ? `${inst} 14-bit ODDR Parallel DAC Bus` : undefined);
        }
        const clkPin = findPinForSlot(nodePins, 'DAC_CLK', 14);
        registerScalarPort(
          `${slug}_dac_clk`,
          'O',
          claimUserNodePin(clkPin, 'V20'),
          `${inst}/dac_clk`,
          { comment: `${inst} DAC Sample/Write Clock Output (ODDR)` }
        );
        break;
      }

      case 'axi_pwm': {
        const portName = `${slug}_pwm_out`;
        tclLines.push(
          `create_bd_port -dir O -from 5 -to 0 ${portName}`,
          `connect_bd_net [get_bd_ports ${portName}] [get_bd_pins ${inst}/pwm_out]`
        );
        const preferredList = ['L16', 'K19', 'K18', 'J19', 'G19', 'G20'];
        for (let b = 0; b < 6; b++) {
          const slotPin = findPinForSlot(nodePins, `PWM_CH${b}`, b);
          const phys = claimUserNodePin(slotPin, preferredList[b]);
          constrainScalarPort(`${portName}[${b}]`, phys, b === 0 ? `${inst} 6-Ch Hardware PWM Outputs` : undefined);
        }
        break;
      }

      case 'pdm_mic': {
        const pdmClkPin = findPinForSlot(nodePins, 'PDM_CLK', 0);
        const pdmDataPin = findPinForSlot(nodePins, 'PDM_DATA', 1);
        registerScalarPort(
          `${slug}_pdm_clk`,
          'O',
          claimUserNodePin(pdmClkPin, 'J19'),
          `${inst}/pdm_clk`,
          { comment: `${inst} MEMS PDM Microphone Clock Output (~3.125MHz)` }
        );
        registerScalarPort(
          `${slug}_pdm_in`,
          'I',
          claimUserNodePin(pdmDataPin, 'K19'),
          `${inst}/pdm_in`,
          { comment: `${inst} MEMS PDM Microphone Serial Data Input` }
        );
        break;
      }

      case 'tdm_audio': {
        const sdataPin = findPinForSlot(nodePins, 'TDM_SDATA', 0);
        const bclkPin = findPinForSlot(nodePins, 'TDM_BCLK', 1);
        const fsyncPin = findPinForSlot(nodePins, 'TDM_FSYNC', 2);
        registerScalarPort(
          `${slug}_tdm_sdata`,
          'I',
          claimUserNodePin(sdataPin, 'G19'),
          `${inst}/tdm_sdata`,
          { comment: `${inst} TDM 8-Ch Serial Data Input` }
        );
        registerScalarPort(
          `${slug}_tdm_bclk`,
          'O',
          claimUserNodePin(bclkPin, 'L16'),
          `${inst}/tdm_bclk`,
          { comment: `${inst} TDM Bit Clock Output` }
        );
        registerScalarPort(
          `${slug}_tdm_fsync`,
          'O',
          claimUserNodePin(fsyncPin, 'L17'),
          `${inst}/tdm_fsync`,
          { comment: `${inst} TDM Frame Sync Output` }
        );
        break;
      }

      case 'dvp_cam': {
        const camDataPort = `${slug}_cam_d`;
        tclLines.push(
          `create_bd_port -dir I -from 7 -to 0 ${camDataPort}`,
          `connect_bd_net [get_bd_ports ${camDataPort}] [get_bd_pins ${inst}/cam_d]`
        );
        const camDefaults = ['F19', 'F20', 'H18', 'D20', 'H17', 'C20', 'B19', 'A20'];
        for (let b = 0; b < 8; b++) {
          const slotPin = findPinForSlot(nodePins, `CAM_D${b}`, b);
          const phys = claimUserNodePin(slotPin, camDefaults[b]);
          constrainScalarPort(`${camDataPort}[${b}]`, phys, b === 0 ? `${inst} DVP 8-bit Camera Pixel Bus D[7:0]` : undefined);
        }
        registerScalarPort(
          `${slug}_cam_pclk`,
          'I',
          claimUserNodePin(findPinForSlot(nodePins, 'CAM_PCLK', 8), 'K17'),
          `${inst}/cam_pclk`,
          { comment: `${inst} DVP Camera Pixel Clock Input (2-FF synchronized)` }
        );
        registerScalarPort(
          `${slug}_cam_vsync`,
          'I',
          claimUserNodePin(findPinForSlot(nodePins, 'CAM_VSYNC', 9), 'E19'),
          `${inst}/cam_vsync`,
          { comment: `${inst} DVP Camera Vertical Frame Sync Input` }
        );
        registerScalarPort(
          `${slug}_cam_href`,
          'I',
          claimUserNodePin(findPinForSlot(nodePins, 'CAM_HREF', 10), 'D19'),
          `${inst}/cam_href`,
          { comment: `${inst} DVP Camera Line Valid (HREF) Input` }
        );
        registerScalarPort(
          `${slug}_cam_xclk`,
          'O',
          claimUserNodePin(findPinForSlot(nodePins, 'CAM_XCLK', 11), 'D18'),
          `${inst}/cam_xclk`,
          { comment: `${inst} DVP Camera 25 MHz MCLK Output` }
        );
        break;
      }

      case 'hdmi_tx': {
        const clkP = `${slug}_tmds_clk_p`;
        const clkN = `${slug}_tmds_clk_n`;
        const dataP = `${slug}_tmds_data_p`;
        const dataN = `${slug}_tmds_data_n`;
        tclLines.push(
          `create_bd_port -dir O ${clkP}`,
          `create_bd_port -dir O ${clkN}`,
          `create_bd_port -dir O -from 2 -to 0 ${dataP}`,
          `create_bd_port -dir O -from 2 -to 0 ${dataN}`,
          `connect_bd_net [get_bd_ports ${clkP}] [get_bd_pins ${inst}/tmds_clk_p]`,
          `connect_bd_net [get_bd_ports ${clkN}] [get_bd_pins ${inst}/tmds_clk_n]`,
          `connect_bd_net [get_bd_ports ${dataP}] [get_bd_pins ${inst}/tmds_data_p]`,
          `connect_bd_net [get_bd_ports ${dataN}] [get_bd_pins ${inst}/tmds_data_n]`
        );
        const hdmiSlotOrder = [
          { key: 'TMDS_CLK_P', def: 'V20' },
          { key: 'TMDS_CLK_N', def: 'U19' },
          { key: 'TMDS_D0_P', def: 'U20' },
          { key: 'TMDS_D0_N', def: 'T19' },
          { key: 'TMDS_D1_P', def: 'P19' },
          { key: 'TMDS_D1_N', def: 'T20' },
          { key: 'TMDS_D2_P', def: 'R18' },
          { key: 'TMDS_D2_N', def: 'R19' },
        ];
        const chosen = hdmiSlotOrder.map((s, idx) =>
          claimUserNodePin(findPinForSlot(nodePins, s.key, idx), s.def)
        );
        constrainScalarPort(clkP, chosen[0], `${inst} HDMI Output CLK P/N & 3x TMDS Lanes`);
        constrainScalarPort(clkN, chosen[1]);
        for (let b = 0; b < 3; b++) {
          constrainScalarPort(`${dataP}[${b}]`, chosen[2 + b * 2]);
          constrainScalarPort(`${dataN}[${b}]`, chosen[3 + b * 2]);
        }
        break;
      }

      case 'axi_iic': {
        const intfPort = `${slug}_iic`;
        tclLines.push(
          `create_bd_intf_port -mode Master -vlnv xilinx.com:interface:iic_rtl:1.0 ${intfPort}`,
          `connect_bd_intf_net [get_bd_intf_pins ${inst}/IIC] [get_bd_intf_ports ${intfPort}]`
        );
        const sclPin = findPinForSlot(nodePins, 'IIC_SCL', 0);
        const sdaPin = findPinForSlot(nodePins, 'IIC_SDA', 1);
        constrainScalarPort(`${intfPort}_scl_io`, claimUserNodePin(sclPin, 'C20'), `${inst} AXI IIC SCL/SDA`);
        constrainScalarPort(`${intfPort}_sda_io`, claimUserNodePin(sdaPin, 'B20'));
        break;
      }

      case 'axi_qspi': {
        const intfPort = `${slug}_spi`;
        tclLines.push(
          `create_bd_intf_port -mode Master -vlnv xilinx.com:interface:spi_rtl:1.0 ${intfPort}`,
          `connect_bd_intf_net [get_bd_intf_pins ${inst}/SPI_0] [get_bd_intf_ports ${intfPort}]`
        );
        const sckPin = findPinForSlot(nodePins, 'SPI_SCK', 0);
        const mosiPin = findPinForSlot(nodePins, 'SPI_MOSI', 1);
        const misoPin = findPinForSlot(nodePins, 'SPI_MISO', 2);
        const ssPin = findPinForSlot(nodePins, 'SPI_SS0', 3);
        constrainScalarPort(`${intfPort}_sck_io`, claimUserNodePin(sckPin, 'B19'), `${inst} AXI Quad-SPI Master (SCK/MOSI/MISO/SS0)`);
        constrainScalarPort(`${intfPort}_io0_io`, claimUserNodePin(mosiPin, 'A20'));
        constrainScalarPort(`${intfPort}_io1_io`, claimUserNodePin(misoPin, 'D19'));
        constrainScalarPort(`${intfPort}_ss_io[0]`, claimUserNodePin(ssPin, 'D18'));
        break;
      }

      case 'axi_uartlite': {
        const intfPort = `${slug}_uart`;
        tclLines.push(
          `create_bd_intf_port -mode Master -vlnv xilinx.com:interface:uart_rtl:1.0 ${intfPort}`,
          `connect_bd_intf_net [get_bd_intf_pins ${inst}/UART] [get_bd_intf_ports ${intfPort}]`
        );
        const rxPin = findPinForSlot(nodePins, 'UART_RXD', undefined) || nodePins.find((p) => p.direction === 'in') || nodePins[0];
        const txPin = findPinForSlot(nodePins, 'UART_TXD', undefined) || nodePins.find((p) => p.direction === 'out') || nodePins[1];
        constrainScalarPort(`${intfPort}_rxd`, claimUserNodePin(rxPin, 'V20'), `${inst} AXI UARTLite RX/TX`);
        constrainScalarPort(`${intfPort}_txd`, claimUserNodePin(txPin, 'U20'));
        break;
      }

      case 'gpio_pin': {
        const intfPort = `${slug}_gpio`;
        const width = Math.max(1, Math.min(8, nodePins.length || 2));
        const allInputs = nodePins.length > 0 && nodePins.every((p) => p.direction === 'in');
        const allOutputs = nodePins.length === 0 || nodePins.every((p) => p.direction === 'out');
        const suffix = allInputs ? 'tri_i' : allOutputs ? 'tri_o' : 'tri_io';

        tclLines.push(
          `create_bd_intf_port -mode Master -vlnv xilinx.com:interface:gpio_rtl:1.0 ${intfPort}`,
          `connect_bd_intf_net [get_bd_intf_pins ${inst}/GPIO] [get_bd_intf_ports ${intfPort}]`
        );
        const defaults = ['W13', 'W14', 'M20', 'M18', 'L16', 'K19', 'A20', 'H16'];
        for (let b = 0; b < width; b++) {
          const slotPin = findPinForSlot(nodePins, `GPIO_${b}`, b);
          const phys = claimUserNodePin(slotPin, defaults[b]);
          const portRef = width === 1 ? `${intfPort}_${suffix}[0]` : `${intfPort}_${suffix}[${b}]`;
          constrainScalarPort(portRef, phys, b === 0 ? `${inst} AXI GPIO (${width}-bit)` : undefined);
        }
        break;
      }

      case 'i2s_rx': {
        const sdataPin = findPinForSlot(nodePins, 'I2S_SDATA', 0);
        const lrclkPin = findPinForSlot(nodePins, 'I2S_LRCLK', 1);
        const sclkPin = findPinForSlot(nodePins, 'I2S_SCLK', 2);
        registerScalarPort(
          `${slug}_sdata_in`,
          'I',
          claimUserNodePin(sdataPin, 'M20'),
          `${inst}/sdata_0_in`,
          { comment: `${inst} I2S Receiver Pins (SDATA, LRCLK, SCLK)` }
        );
        registerScalarPort(`${slug}_lrclk`, 'O', claimUserNodePin(lrclkPin, 'L16'), `${inst}/lrclk_out`);
        registerScalarPort(`${slug}_sclk`, 'O', claimUserNodePin(sclkPin, 'K19'), `${inst}/sclk_out`);
        break;
      }

      case 'i2s_tx': {
        const sdataPin = findPinForSlot(nodePins, 'I2S_SDATA', 0);
        const lrclkPin = findPinForSlot(nodePins, 'I2S_LRCLK', 1);
        const sclkPin = findPinForSlot(nodePins, 'I2S_SCLK', 2);
        registerScalarPort(
          `${slug}_sdata_out`,
          'O',
          claimUserNodePin(sdataPin, 'M18'),
          `${inst}/sdata_0_out`,
          { comment: `${inst} I2S Transmitter Pins (SDATA, LRCLK, SCLK)` }
        );
        registerScalarPort(`${slug}_lrclk`, 'O', claimUserNodePin(lrclkPin, 'L19'), `${inst}/lrclk_out`);
        registerScalarPort(`${slug}_sclk`, 'O', claimUserNodePin(sclkPin, 'L20'), `${inst}/sclk_out`);
        break;
      }

      case 'emio_gmii': {
        if (emioGmiiWired) {
          tclLines.push(`# Skipping duplicate EMIO_GMII external PHY ports for ${inst} (PS7 has single ENET0 EMIO)`);
          break;
        }
        emioGmiiWired = true;
        tclLines.push(
          `# Wire PS7 ENET0 EMIO GMII to EBAZ4205 IP101GA PHY bridge (${inst})`,
          `safe_connect_net processing_system7_0/ENET0_GMII_TX_EN ${inst}/enet0_gmii_tx_en`,
          `safe_connect_net processing_system7_0/ENET0_GMII_TX_ER ${inst}/enet0_gmii_tx_er`,
          `safe_connect_net processing_system7_0/ENET0_GMII_TXD ${inst}/enet0_gmii_txd`,
          `safe_connect_net processing_system7_0/ENET0_GMII_TX_CLK ${inst}/enet0_gmii_tx_clk`,
          `safe_connect_net processing_system7_0/ENET0_GMII_RX_CLK ${inst}/enet0_gmii_rx_clk`,
          `safe_connect_net processing_system7_0/ENET0_GMII_RX_DV ${inst}/enet0_gmii_rx_dv`,
          `safe_connect_net processing_system7_0/ENET0_GMII_RX_ER ${inst}/enet0_gmii_rx_er`,
          `safe_connect_net processing_system7_0/ENET0_GMII_RXD ${inst}/enet0_gmii_rxd`,
          `safe_connect_net processing_system7_0/ENET0_GMII_COL ${inst}/enet0_gmii_col`,
          `safe_connect_net processing_system7_0/ENET0_GMII_CRS ${inst}/enet0_gmii_crs`,
          `create_bd_port -dir I phy_tx_clk`,
          `create_bd_port -dir I phy_rx_clk`,
          `create_bd_port -dir I phy_rx_dv`,
          `create_bd_port -dir I -from 3 -to 0 phy_rxd`,
          `create_bd_port -dir O phy_tx_en`,
          `create_bd_port -dir O -from 3 -to 0 phy_txd`,
          `connect_bd_net [get_bd_ports phy_tx_clk] [get_bd_pins ${inst}/phy_tx_clk]`,
          `connect_bd_net [get_bd_ports phy_rx_clk] [get_bd_pins ${inst}/phy_rx_clk]`,
          `connect_bd_net [get_bd_ports phy_rx_dv] [get_bd_pins ${inst}/phy_rx_dv]`,
          `connect_bd_net [get_bd_ports phy_rxd] [get_bd_pins ${inst}/phy_rxd]`,
          `connect_bd_net [get_bd_ports phy_tx_en] [get_bd_pins ${inst}/phy_tx_en]`,
          `connect_bd_net [get_bd_ports phy_txd] [get_bd_pins ${inst}/phy_txd]`,
          `create_bd_intf_port -mode Master -vlnv xilinx.com:interface:mdio_rtl:1.0 MDIO_ETHERNET_0_0`,
          `connect_bd_intf_net [get_bd_intf_pins processing_system7_0/MDIO_ETHERNET_0] [get_bd_intf_ports MDIO_ETHERNET_0_0]`
        );
        xdcLines.push(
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
          `create_clock -period 40.000 -name phy_rx_clk [get_ports {phy_rx_clk}]`,
          `create_clock -period 40.000 -name phy_tx_clk [get_ports {phy_tx_clk}]`,
          ``
        );
        break;
      }

      default:
        break;
    }
  }

  // 3. Any extra standalone board output pins attached to PS nodes (e.g., LED_Green W13 on telemetry_sink)
  // Become clean constant-driven active status LED ports so Vivado has ZERO unconstrained or dangling ports
  for (const pm of pins) {
    if (pm.headerGroup === 'SD' || pm.headerGroup === 'EMIO_ETH') continue;
    if (/^MIO/i.test(pm.ebazPin)) continue;
    const pinUpper = pm.ebazPin.toUpperCase();
    if (pinUpper === 'N18' || EMIO_ETH_RESERVED_PINS.has(pinUpper)) continue;
    if (plNodeIds.has(pm.nodeId)) continue; // Already routed on the owning PL cell

    if (pm.direction === 'out') {
      registerScalarPort(
        pm.signalName,
        'O',
        claimUserNodePin(pm, pinUpper),
        null,
        { constantVal: 1, comment: `Board Status Output (${pm.signalName})` }
      );
    }
  }

  if (xdcLines.length <= 5) {
    xdcLines.push(`# No external PL physical pins required by current design.`);
  }

  return { tclLines, xdcLines, wiredClkNets };
}

function renderPlCellTcl(
  node: SchematicNode,
  cellClkMhz: number,
  pins: PinMapping[],
  ilaUseAxi: boolean,
  wizInMhz: number,
  wizFromPin: boolean,
  vdmaMode: { mm2s: boolean; s2mm: boolean } = { mm2s: true, s2mm: true }
): string {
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

    case 'clock_wiz': {
      const inFreqStr = Number(wizInMhz || 50).toFixed(3);
      const outFreqStr = Number(cfg.clockFreqMhz || 125).toFixed(3);
      return `# [PL] MMCM / PLL Clock Wizard (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.PRIM_SOURCE {${wizFromPin ? 'Single_ended_clock_capable_pin' : 'Global_buffer'}} \\
  CONFIG.PRIM_IN_FREQ {${inFreqStr}} \\
  CONFIG.CLKOUT1_REQUESTED_OUT_FREQ {${outFreqStr}} \\
  CONFIG.RESET_TYPE {ACTIVE_LOW} \\
] [get_bd_cells ${inst}]`;
    }

    case 'proc_reset':
      return `# [PL] Processor System Reset (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}`;

    case 'dma_controller': {
      const burst = clampPow2(cfg.burstLength, 2, 256, 16);
      return `# [PL] AXI DMA (${node.label} @ ${cfg.baseAddress || '0x40400000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.c_include_sg {0} \\
  CONFIG.c_sg_include_stscntrl_strm {0} \\
  CONFIG.c_include_mm2s {0} \\
  CONFIG.c_include_s2mm {1} \\
  CONFIG.c_s2mm_burst_size {${burst}} \\
  CONFIG.c_m_axi_s2mm_data_width {32} \\
  CONFIG.c_s_axis_s2mm_tdata_width {32} \\
] [get_bd_cells ${inst}]`;
    }

    case 'axi_vdma': {
      const burst = clampPow2(cfg.burstLength, 2, 256, 32);
      const incMm2s = vdmaMode.mm2s ? 1 : 0;
      const incS2mm = vdmaMode.s2mm ? 1 : 0;
      const mm2sProps = incMm2s
        ? `  CONFIG.c_mm2s_max_burst_length {${burst}} \\\n  CONFIG.c_m_axis_mm2s_tdata_width {32} \\`
        : '';
      const s2mmProps = incS2mm
        ? `  CONFIG.c_s2mm_max_burst_length {${burst}} \\\n  CONFIG.c_s_axis_s2mm_tdata_width {32} \\`
        : '';
      return `# [PL] AXI Video DMA (${node.label} @ ${cfg.baseAddress || '0x43000000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.c_num_fstores {3} \\
  CONFIG.c_include_mm2s {${incMm2s}} \\
  CONFIG.c_include_s2mm {${incS2mm}} \\
${mm2sProps ? mm2sProps + '\n' : ''}${s2mmProps ? s2mmProps + '\n' : ''}] [get_bd_cells ${inst}]`;
    }

    case 'fifo_buffer': {
      const depth = clampPow2(cfg.bufferSize, 16, 32768, 4096);
      return `# [PL] AXI-Stream Data FIFO (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.FIFO_DEPTH {${depth}} \\
  CONFIG.TDATA_NUM_BYTES {4} \\
  CONFIG.HAS_TLAST {1} \\
] [get_bd_cells ${inst}]`;
    }

    case 'fir_filter':
      return `# [PL] FIR Compiler Accelerator (${node.label}, 2-path IQ 16-bit)
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.CoefficientSource {Vector} \\
  CONFIG.CoefficientVector {6,0,-4,-3,5,6,-6,-13,7,44,64,44,7,-13,-6,6,5,-3,-4,0,6} \\
  CONFIG.Number_Paths {2} \\
  CONFIG.Sample_Frequency {1} \\
  CONFIG.Clock_Frequency {${cellClkMhz}} \\
  CONFIG.Data_Width {16} \\
  CONFIG.Output_Rounding_Mode {Truncate_LSBs} \\
  CONFIG.Output_Width {16} \\
  CONFIG.DATA_Has_TLAST {Packet_Framing} \\
  CONFIG.Has_ARESETn {true} \\
] [get_bd_cells ${inst}]
catch { set_property CONFIG.M_DATA_Has_TREADY {true} [get_bd_cells ${inst}] }`;

    case 'fft_pl_ip': {
      // Cap at 8192-pt so pipelined_streaming_io fits inside Zynq-7010's 60 BRAM36k blocks
      const xfftLen = clampPow2(cfg.fftSize, 8, 8192, 2048);
      return `# [PL] Xilinx Pipelined FFT (${node.label}, ${xfftLen}-pt, Scaled Forward FFT)
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.transform_length {${xfftLen}} \\
  CONFIG.implementation_options {pipelined_streaming_io} \\
  CONFIG.input_width {16} \\
  CONFIG.phase_factor_width {16} \\
  CONFIG.scaling_options {scaled} \\
  CONFIG.rounding_modes {convergent_rounding} \\
  CONFIG.aresetn {true} \\
] [get_bd_cells ${inst}]`;
    }

    case 'cic_decimator':
      return `# [PL] CIC Compiler Decimator (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.Filter_Type {Decimation} \\
  CONFIG.Number_Of_Stages {5} \\
  CONFIG.Fixed_Or_Initial_Rate {64} \\
  CONFIG.Number_Of_Channels {1} \\
  CONFIG.Input_Data_Width {32} \\
  CONFIG.Quantization {Truncation} \\
  CONFIG.Output_Data_Width {32} \\
] [get_bd_cells ${inst}]
catch { set_property CONFIG.Has_ARESETN {true} [get_bd_cells ${inst}] }`;

    case 'cordic_ip':
      return `# [PL] CORDIC Rect-to-Polar Magnitude/Phase (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.Functional_Selection {Translate} \\
  CONFIG.Data_Format {SignedFraction} \\
  CONFIG.Input_Width {16} \\
  CONFIG.Output_Width {16} \\
  CONFIG.aresetn {true} \\
] [get_bd_cells ${inst}]
catch { set_property CONFIG.cartesian_has_tlast {true} [get_bd_cells ${inst}] }`;

    case 'signal_source':
      return `# [PL] DDS Compiler NCO (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.PartsPresent {Phase_Generator_and_SIN_COS_LUT} \\
  CONFIG.DDS_Clock_Rate {${cellClkMhz}} \\
  CONFIG.Parameter_Entry {Hardware_Parameters} \\
  CONFIG.Phase_Width {32} \\
  CONFIG.Output_Width {16} \\
  CONFIG.Has_ARESETn {true} \\
] [get_bd_cells ${inst}]`;

    case 'complex_mult':
      return `# [PL] DSP48 Complex Multiplier (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.APortWidth {16} \\
  CONFIG.BPortWidth {16} \\
  CONFIG.OutputWidth {16} \\
] [get_bd_cells ${inst}]
catch { set_property CONFIG.ARESETN {true} [get_bd_cells ${inst}] }`;

    case 'viterbi_fec':
      return `# [PL] Viterbi FEC Decoder (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
catch { set_property CONFIG.Has_ARESETn {true} [get_bd_cells ${inst}] }`;

    case 'i2s_rx':
      return `# [PL] I2S Master Audio Receiver (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list CONFIG.C_IS_MASTER {1} CONFIG.C_DWIDTH {24}] [get_bd_cells ${inst}]`;

    case 'i2s_tx':
      return `# [PL] I2S Master Audio Transmitter (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list CONFIG.C_IS_MASTER {1} CONFIG.C_DWIDTH {24}] [get_bd_cells ${inst}]`;

    case 'axi_iic':
      return `# [PL] AXI IIC Master (${node.label} @ ${cfg.baseAddress || '0x41600000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list CONFIG.IIC_FREQ_KHZ {400}] [get_bd_cells ${inst}]`;

    case 'axi_qspi':
      return `# [PL] AXI Quad SPI (${node.label} @ ${cfg.baseAddress || '0x41E00000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list CONFIG.C_SPI_MODE {0} CONFIG.C_SCK_RATIO {4} CONFIG.C_USE_STARTUP {0}] [get_bd_cells ${inst}]`;

    case 'axi_uartlite': {
      // At 50MHz, 921600 exceeds axi_uartlite's 3% clock-divider tolerance; use 115200 below 100MHz
      const safeBaud = cellClkMhz >= 100 ? 921600 : 115200;
      return `# [PL] AXI UARTLite (${node.label} @ ${cfg.baseAddress || '0x42C00000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list CONFIG.C_BAUDRATE {${safeBaud}} CONFIG.C_DATA_BITS {8}] [get_bd_cells ${inst}]`;
    }

    case 'gpio_pin': {
      const nodePins = pins.filter(
        (p) => p.nodeId === node.id && p.headerGroup !== 'SD' && p.headerGroup !== 'EMIO_ETH'
      );
      const width = Math.max(1, Math.min(8, nodePins.length || 2));
      const allInputs = nodePins.length > 0 && nodePins.every((p) => p.direction === 'in');
      const allOutputs = nodePins.length === 0 || nodePins.every((p) => p.direction === 'out');
      const modeProp = allInputs
        ? ' CONFIG.C_ALL_INPUTS {1}'
        : allOutputs
        ? ' CONFIG.C_ALL_OUTPUTS {1}'
        : '';
      return `# [PL] AXI GPIO (${node.label} @ ${cfg.baseAddress || '0x41200000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list CONFIG.C_GPIO_WIDTH {${width}}${modeProp}] [get_bd_cells ${inst}]`;
    }

    case 'xadc_wiz':
      return `# [PL] Zynq XADC Wizard (${node.label} @ ${cfg.baseAddress || '0x43C2C000'})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.ENABLE_AXI {true} \\
  CONFIG.ENABLE_AXI4STREAM {true} \\
  CONFIG.CHANNEL_ENABLE_TEMPERATURE {true} \\
  CONFIG.CHANNEL_ENABLE_VP_VN {false} \\
  CONFIG.OT_ALARM {true} \\
] [get_bd_cells ${inst}]`;

    case 'ila_probe': {
      const depth = clampPow2(cfg.bufferSize, 1024, 16384, 4096);
      if (ilaUseAxi) {
        return `# [PL] Integrated Logic Analyzer AXI4-Stream Monitor (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.C_DATA_DEPTH {${depth}} \\
  CONFIG.C_MONITOR_TYPE {AXI} \\
  CONFIG.C_SLOT_0_AXI_PROTOCOL {AXI4S} \\
] [get_bd_cells ${inst}]`;
      }
      return `# [PL] Integrated Logic Analyzer Native Probe (${node.label})
create_bd_cell -type ip -vlnv ${vlnv} ${inst}
set_property -dict [list \\
  CONFIG.C_DATA_DEPTH {${depth}} \\
  CONFIG.C_MONITOR_TYPE {Native} \\
  CONFIG.C_NUM_OF_PROBES {1} \\
] [get_bd_cells ${inst}]`;
    }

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
  const clkGenNode = plNodes.find((n) => n.type === 'clock_gen');
  const ps7FclkMhz = Math.min(200, Math.max(10, Math.round(Number(project.clockFreqMhz) || 50)));

  const dmaNode = plNodes.find((n) => n.type === 'dma_controller');
  const vdmaNode = plNodes.find((n) => n.type === 'axi_vdma');
  const hasRtcI2cPs = psNodes.some((n) => n.type === 'ps_mio_i2c');
  const hasHpDma = Boolean(dmaNode || vdmaNode);

  // Determine if any ILA probe receives an AXI-Stream edge
  const ilaNodesWithAxiStream = new Set<string>();
  for (const e of edges) {
    const tgt = nodeMap.get(e.target);
    const src = nodeMap.get(e.source);
    if (tgt?.type === 'ila_probe' && src && getNodeDomain(src) === 'pl' && e.signalType !== 'clock') {
      ilaNodesWithAxiStream.add(tgt.id);
    }
  }

  // External port + XDC plan (1-to-1 guaranteed)
  const extPlan = buildExternalPortAndXdcPlan(project, nodes, pins, ps7FclkMhz);

  // Clock domain tracking per cell instance
  interface ClockDomainInfo {
    clkNet: string;
    rstNet: string;
    freqMhz: number;
  }
  const fclkDomain: ClockDomainInfo = {
    clkNet: 'processing_system7_0/FCLK_CLK0',
    rstNet: `rst_ps7_0_${ps7FclkMhz}M/peripheral_aresetn`,
    freqMhz: ps7FclkMhz,
  };

  const extraResetCells: string[] = [];
  const sourceDomainByNodeId = new Map<string, ClockDomainInfo>();
  if (clkGenNode) {
    const cgInst = sanitizeId(clkGenNode.instanceName || clkGenNode.label);
    const cgRstInst = `rst_${cgInst.toLowerCase()}`;
    sourceDomainByNodeId.set(clkGenNode.id, {
      clkNet: `${cgInst}/BUFG_O`,
      rstNet: `${cgRstInst}/peripheral_aresetn`,
      freqMhz: 50,
    });
  }
  for (const wiz of plNodes.filter((n) => n.type === 'clock_wiz')) {
    const wizInst = sanitizeId(wiz.instanceName || wiz.label);
    const wizRstInst = `rst_${wizInst.toLowerCase()}`;
    sourceDomainByNodeId.set(wiz.id, {
      clkNet: `${wizInst}/clk_out1`,
      rstNet: `${wizRstInst}/peripheral_aresetn`,
      freqMhz: Math.min(400, Math.max(10, Math.round(Number(wiz.config?.clockFreqMhz || 125)))),
    });
  }

  // Determine target cell clock domain from explicit schematic clock edges
  const cellDomainById = new Map<string, ClockDomainInfo>();
  for (const plNode of plNodes) {
    cellDomainById.set(plNode.id, fclkDomain);
  }
  for (const e of edges) {
    if (e.signalType !== 'clock') continue;
    const src = nodeMap.get(e.source);
    const tgt = nodeMap.get(e.target);
    if (!src || !tgt || getNodeDomain(tgt) !== 'pl') continue;
    const srcDom = sourceDomainByNodeId.get(src.id);
    if (srcDom && tgt.type !== 'clock_wiz' && tgt.type !== 'clock_gen') {
      cellDomainById.set(tgt.id, srcDom);
    }
  }

  // Check which secondary clock reset controllers are actually referenced
  const usedClkGenDomain = Array.from(cellDomainById.values()).some(
    (d) => clkGenNode && d.clkNet.startsWith(`${sanitizeId(clkGenNode.instanceName || clkGenNode.label)}/`)
  );
  if (clkGenNode && usedClkGenDomain) {
    const cgInst = sanitizeId(clkGenNode.instanceName || clkGenNode.label);
    const cgRstInst = `rst_${cgInst.toLowerCase()}`;
    extraResetCells.push(
      `create_bd_cell -type ip -vlnv xilinx.com:ip:proc_sys_reset:5.0 ${cgRstInst}`,
      `connect_bd_net [get_bd_pins ${cgInst}/BUFG_O] [get_bd_pins ${cgRstInst}/slowest_sync_clk]`,
      `connect_bd_net [get_bd_pins processing_system7_0/FCLK_RESET0_N] [get_bd_pins ${cgRstInst}/ext_reset_in]`
    );
  }
  for (const wiz of plNodes.filter((n) => n.type === 'clock_wiz')) {
    const wizInst = sanitizeId(wiz.instanceName || wiz.label);
    const wizRstInst = `rst_${wizInst.toLowerCase()}`;
    const usedWiz = Array.from(cellDomainById.values()).some((d) => d.clkNet.startsWith(`${wizInst}/`));
    if (usedWiz) {
      extraResetCells.push(
        `create_bd_cell -type ip -vlnv xilinx.com:ip:proc_sys_reset:5.0 ${wizRstInst}`,
        `connect_bd_net [get_bd_pins ${wizInst}/clk_out1] [get_bd_pins ${wizRstInst}/slowest_sync_clk]`,
        `connect_bd_net [get_bd_pins ${wizInst}/locked] [get_bd_pins ${wizRstInst}/dcm_locked]`,
        `connect_bd_net [get_bd_pins processing_system7_0/FCLK_RESET0_N] [get_bd_pins ${wizRstInst}/ext_reset_in]`
      );
    }
  }

  // Track clk_wiz input clocks and render PL cells (excluding axi_interconnect unless explicitly bridged)
  const wizNodes = plNodes.filter((n) => n.type === 'clock_wiz');
  const firstWizInFromPin = Boolean(wizNodes.length > 0 && !clkGenNode && pins.some((p) => p.ebazPin.toUpperCase() === 'N18'));

  // Precompute active MM2S / S2MM VDMA directions from PL stream edges
  const vdmaModeById = new Map<string, { mm2s: boolean; s2mm: boolean }>();
  for (const vn of plNodes.filter((n) => n.type === 'axi_vdma')) {
    const hasMm2s = edges.some((e) => e.source === vn.id && nodeMap.get(e.target) && getNodeDomain(nodeMap.get(e.target)!) === 'pl' && e.signalType !== 'irq' && e.signalType !== 'clock');
    const hasS2mm = edges.some((e) => e.target === vn.id && nodeMap.get(e.source) && getNodeDomain(nodeMap.get(e.source)!) === 'pl' && e.signalType !== 'irq' && e.signalType !== 'clock');
    vdmaModeById.set(vn.id, {
      mm2s: hasMm2s || !hasS2mm,
      s2mm: hasS2mm,
    });
  }

  const instantiatedPlNodes = plNodes.filter((n) => n.type !== 'axi_interconnect');
  const rtlAddCommands =
    rtlFiles.length > 0
      ? rtlFiles.map((f) => `add_files -norecurse ./rtl/${f.filename}`).join('\n') +
        '\nupdate_compile_order -fileset sources_1'
      : '# (Only built-in Xilinx catalog IP cores required)';

  const plIpTcl = instantiatedPlNodes
    .map((n, idx) => {
      const dom = cellDomainById.get(n.id) || fclkDomain;
      const wizFromPin = n.type === 'clock_wiz' && idx === instantiatedPlNodes.indexOf(wizNodes[0]) && firstWizInFromPin;
      const wizInMhz = wizFromPin ? 50 : clkGenNode ? 50 : ps7FclkMhz;
      return renderPlCellTcl(
        n,
        dom.freqMhz,
        pins,
        ilaNodesWithAxiStream.has(n.id),
        wizInMhz,
        wizFromPin,
        vdmaModeById.get(n.id)
      );
    })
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

  // Collect schematic edges for PL->PS IRQs/HP0 and PL->PL clock/stream/net links
  const dynamicWireLines: string[] = [];
  const emittedWires = new Set<string>();
  const drivenNetTargets = new Set<string>(extPlan.wiredClkNets);
  const irqSources: string[] = [];
  const hp0Masters: string[] = [];

  interface StreamConnection {
    srcNode: SchematicNode;
    srcPin: string;
    tgtNode: SchematicNode;
    tgtPin: string;
  }
  const streamConns: StreamConnection[] = [];
  const drivenCmpyPortB = new Set<string>();

  for (const e of edges) {
    const src = nodeMap.get(e.source);
    const tgt = nodeMap.get(e.target);
    if (!src || !tgt) continue;

    const srcDomain = getNodeDomain(src);
    const tgtDomain = getNodeDomain(tgt);
    if (srcDomain === 'ps' && tgtDomain === 'ps') continue;

    if (srcDomain === 'pl' && tgtDomain === 'ps') {
      const sPin = resolveBdEdgePins(src, e.sourceHandle, 'source', ilaNodesWithAxiStream.has(src.id));
      if (e.signalType === 'irq' && sPin?.kind === 'net') {
        let irqPath = sPin.path;
        if (src.type === 'axi_vdma') {
          const mode = vdmaModeById.get(src.id);
          if (mode && !mode.mm2s && mode.s2mm) {
            irqPath = `${sanitizeId(src.instanceName || src.label)}/s2mm_introut`;
          }
        }
        if (!irqSources.includes(`[get_bd_pins ${irqPath}]`)) {
          irqSources.push(`[get_bd_pins ${irqPath}]`);
        }
      } else if (sPin?.kind === 'intf' && src.type === 'dma_controller') {
        if (!hp0Masters.includes(sPin.path)) {
          hp0Masters.push(sPin.path);
        }
      }
      continue;
    }

    if (srcDomain !== 'pl' || tgtDomain !== 'pl') continue;
    if (src.type === 'axi_interconnect' || tgt.type === 'axi_interconnect') continue;

    const sPin = resolveBdEdgePins(src, e.sourceHandle, 'source', ilaNodesWithAxiStream.has(src.id));
    const tPin = resolveBdEdgePins(tgt, e.targetHandle, 'target', ilaNodesWithAxiStream.has(tgt.id));
    if (!sPin || !tPin) continue;

    if (sPin.kind === 'intf' && tPin.kind === 'intf') {
      // Strictly connect genuine AXI4-Stream interfaces (never AXI-MM or physical external ports)
      if (tPin.path.endsWith('/S_AXI') || sPin.path.endsWith('/M_AXI_S2MM') || sPin.path.endsWith('/M_AXI_MM2S')) {
        continue;
      }
      streamConns.push({ srcNode: src, srcPin: sPin.path, tgtNode: tgt, tgtPin: tPin.path });
      if (tgt.type === 'complex_mult' && tPin.path.endsWith('/S_AXIS_B')) {
        drivenCmpyPortB.add(tgt.id);
      }
    } else if (sPin.kind === 'net' && tPin.kind === 'net') {
      if (!drivenNetTargets.has(tPin.path)) {
        drivenNetTargets.add(tPin.path);
        const cmd = `safe_connect_net ${sPin.path} ${tPin.path}`;
        if (!emittedWires.has(cmd)) {
          emittedWires.add(cmd);
          dynamicWireLines.push(cmd);
        }
      }
    }
  }

  // Always wire active axi_dma / axi_vdma AXI-MM masters to HP0
  for (const plNode of instantiatedPlNodes) {
    const inst = sanitizeId(plNode.instanceName || plNode.label);
    if (plNode.type === 'dma_controller') {
      const p = `${inst}/M_AXI_S2MM`;
      if (!hp0Masters.includes(p)) hp0Masters.push(p);
    } else if (plNode.type === 'axi_vdma') {
      const mode = vdmaModeById.get(plNode.id) || { mm2s: true, s2mm: false };
      if (mode.mm2s) {
        const mm2s = `${inst}/M_AXI_MM2S`;
        if (!hp0Masters.includes(mm2s)) hp0Masters.push(mm2s);
      }
      if (mode.s2mm) {
        const s2mm = `${inst}/M_AXI_S2MM`;
        if (!hp0Masters.includes(s2mm)) hp0Masters.push(s2mm);
      }
    }
  }

  // Wire clock_wiz & proc_reset default clock/reset nets cleanly
  for (const plNode of instantiatedPlNodes) {
    const inst = sanitizeId(plNode.instanceName || plNode.label);
    if (plNode.type === 'clock_wiz') {
      const clkIn = `${inst}/clk_in1`;
      if (!drivenNetTargets.has(clkIn)) {
        drivenNetTargets.add(clkIn);
        const fallbackClk = clkGenNode
          ? `${sanitizeId(clkGenNode.instanceName || clkGenNode.label)}/BUFG_O`
          : 'processing_system7_0/FCLK_CLK0';
        dynamicWireLines.push(`safe_connect_net ${fallbackClk} ${clkIn}`);
      }
      const rstIn = `${inst}/resetn`;
      if (!drivenNetTargets.has(rstIn)) {
        drivenNetTargets.add(rstIn);
        dynamicWireLines.push(`safe_connect_net rst_ps7_0_${ps7FclkMhz}M/peripheral_aresetn ${rstIn}`);
      }
    } else if (plNode.type === 'proc_reset') {
      const slowClk = `${inst}/slowest_sync_clk`;
      if (!drivenNetTargets.has(slowClk)) {
        drivenNetTargets.add(slowClk);
        dynamicWireLines.push(`safe_connect_net processing_system7_0/FCLK_CLK0 ${slowClk}`);
      }
      const extRst = `${inst}/ext_reset_in`;
      if (!drivenNetTargets.has(extRst)) {
        drivenNetTargets.add(extRst);
        dynamicWireLines.push(`safe_connect_net processing_system7_0/FCLK_RESET0_N ${extRst}`);
      }
    }
  }

  // Wire remaining cell clock & reset pins using each cell's assigned ClockDomainInfo
  const clkResetLines: string[] = [];
  for (const plNode of instantiatedPlNodes) {
    const inst = sanitizeId(plNode.instanceName || plNode.label);
    const dom = cellDomainById.get(plNode.id) || fclkDomain;
    const clkPins = getBdClkPins(plNode);
    const rstPins = getBdResetPins(plNode);

    for (const clkPin of clkPins) {
      const fullClkPin = `${inst}/${clkPin}`;
      if (!drivenNetTargets.has(fullClkPin)) {
        drivenNetTargets.add(fullClkPin);
        // i2s AXI-Lite control interface stays synced to FCLK_CLK0
        const targetNet = clkPin === 's_axi_ctrl_aclk' ? fclkDomain.clkNet : dom.clkNet;
        clkResetLines.push(`safe_connect_net ${targetNet} ${fullClkPin}`);
      }
    }
    for (const rstPin of rstPins) {
      const fullRstPin = `${inst}/${rstPin}`;
      if (!drivenNetTargets.has(fullRstPin)) {
        drivenNetTargets.add(fullRstPin);
        const targetRst = rstPin === 's_axi_ctrl_aresetn' ? fclkDomain.rstNet : dom.rstNet;
        clkResetLines.push(`safe_connect_net ${targetRst} ${fullRstPin}`);
      }
    }
    if (plNode.type === 'i2s_rx' || plNode.type === 'i2s_tx') {
      const activeHighRst = dom.rstNet.replace(/peripheral_aresetn$/, 'peripheral_reset');
      clkResetLines.push(`safe_connect_net ${activeHighRst} ${inst}/aud_mrst`);
    }
  }

  // Resolve AXI-Stream fanout (axis_broadcaster), cross-clock CDC (axis_clock_converter), and fan-in (axis_switch)
  const bySourcePin = new Map<string, StreamConnection[]>();
  for (const c of streamConns) {
    const arr = bySourcePin.get(c.srcPin) || [];
    arr.push(c);
    bySourcePin.set(c.srcPin, arr);
  }

  let cdcCounter = 0;
  let bcastCounter = 0;
  let switchCounter = 0;

  interface FinalTargetFeed {
    srcPinPath: string;
    srcNode: SchematicNode;
    tgtNode: SchematicNode;
    tgtPinPath: string;
  }
  const resolvedFeeds: FinalTargetFeed[] = [];

  for (const [srcPin, group] of bySourcePin.entries()) {
    const srcNode = group[0].srcNode;
    const srcDom = cellDomainById.get(srcNode.id) || fclkDomain;

    if (group.length === 1) {
      resolvedFeeds.push({
        srcPinPath: srcPin,
        srcNode,
        tgtNode: group[0].tgtNode,
        tgtPinPath: group[0].tgtPin,
      });
    } else {
      bcastCounter++;
      const bInst = `axis_bcast_${bcastCounter}`;
      dynamicWireLines.push(
        `create_bd_cell -type ip -vlnv xilinx.com:ip:axis_broadcaster:1.1 ${bInst}`,
        `set_property -dict [list CONFIG.NUM_MI {${group.length}} CONFIG.S_TDATA_NUM_BYTES {4} CONFIG.M_TDATA_NUM_BYTES {4} CONFIG.HAS_TLAST {1}] [get_bd_cells ${bInst}]`,
        `safe_connect_net ${srcDom.clkNet} ${bInst}/aclk`,
        `safe_connect_net ${srcDom.rstNet} ${bInst}/aresetn`,
        `connect_bd_intf_net [get_bd_intf_pins ${srcPin}] [get_bd_intf_pins ${bInst}/S_AXIS]`
      );
      group.forEach((g, idx) => {
        const mIdx = String(idx).padStart(2, '0');
        resolvedFeeds.push({
          srcPinPath: `${bInst}/M${mIdx}_AXIS`,
          srcNode,
          tgtNode: g.tgtNode,
          tgtPinPath: g.tgtPin,
        });
      });
    }
  }

  // Group resolved feeds by target pin (handling cross-clock CDC and N-to-1 switch)
  const byTargetPin = new Map<string, FinalTargetFeed[]>();
  for (const f of resolvedFeeds) {
    const arr = byTargetPin.get(f.tgtPinPath) || [];
    arr.push(f);
    byTargetPin.set(f.tgtPinPath, arr);
  }

  const alignStreamClock = (
    srcPinPath: string,
    srcDom: ClockDomainInfo,
    tgtDom: ClockDomainInfo
  ): string => {
    if (srcDom.clkNet === tgtDom.clkNet) return srcPinPath;
    cdcCounter++;
    const cdcInst = `axis_cdc_${cdcCounter}`;
    dynamicWireLines.push(
      `create_bd_cell -type ip -vlnv xilinx.com:ip:axis_clock_converter:1.1 ${cdcInst}`,
      `set_property -dict [list CONFIG.TDATA_NUM_BYTES {4} CONFIG.HAS_TLAST {1}] [get_bd_cells ${cdcInst}]`,
      `safe_connect_net ${srcDom.clkNet} ${cdcInst}/s_axis_aclk`,
      `safe_connect_net ${srcDom.rstNet} ${cdcInst}/s_axis_aresetn`,
      `safe_connect_net ${tgtDom.clkNet} ${cdcInst}/m_axis_aclk`,
      `safe_connect_net ${tgtDom.rstNet} ${cdcInst}/m_axis_aresetn`,
      `connect_bd_intf_net [get_bd_intf_pins ${srcPinPath}] [get_bd_intf_pins ${cdcInst}/S_AXIS]`
    );
    return `${cdcInst}/M_AXIS`;
  };

  for (const [tgtPinPath, feeds] of byTargetPin.entries()) {
    const tgtNode = feeds[0].tgtNode;
    const tgtDom = cellDomainById.get(tgtNode.id) || fclkDomain;

    if (feeds.length === 1) {
      const srcDom = cellDomainById.get(feeds[0].srcNode.id) || fclkDomain;
      const alignedSrcPin = alignStreamClock(feeds[0].srcPinPath, srcDom, tgtDom);
      dynamicWireLines.push(
        `connect_bd_intf_net [get_bd_intf_pins ${alignedSrcPin}] [get_bd_intf_pins ${tgtPinPath}]`
      );
    } else {
      switchCounter++;
      const swInst = `axis_sw_${switchCounter}`;
      dynamicWireLines.push(
        `create_bd_cell -type ip -vlnv xilinx.com:ip:axis_switch:1.1 ${swInst}`,
        `set_property -dict [list CONFIG.NUM_SI {${feeds.length}} CONFIG.NUM_MI {1} CONFIG.TDATA_NUM_BYTES {4} CONFIG.HAS_TLAST {1} CONFIG.HAS_TREADY {1}] [get_bd_cells ${swInst}]`,
        `safe_connect_net ${tgtDom.clkNet} ${swInst}/aclk`,
        `safe_connect_net ${tgtDom.rstNet} ${swInst}/aresetn`
      );
      feeds.forEach((f, idx) => {
        const srcDom = cellDomainById.get(f.srcNode.id) || fclkDomain;
        const alignedSrcPin = alignStreamClock(f.srcPinPath, srcDom, tgtDom);
        const sIdx = String(idx).padStart(2, '0');
        dynamicWireLines.push(
          `connect_bd_intf_net [get_bd_intf_pins ${alignedSrcPin}] [get_bd_intf_pins ${swInst}/S${sIdx}_AXIS]`
        );
      });
      dynamicWireLines.push(
        `connect_bd_intf_net [get_bd_intf_pins ${swInst}/M00_AXIS] [get_bd_intf_pins ${tgtPinPath}]`
      );
    }
  }

  // Tie off required Complex Multiplier S_AXIS_B, Native ILA probe0, or any unconnected S_AXIS* inputs
  const drivenStreamTargets = new Set<string>(byTargetPin.keys());
  const floatingAxisTargets: Array<{ pinBase: string }> = [];

  let constIdx = 0;
  for (const plNode of instantiatedPlNodes) {
    const inst = sanitizeId(plNode.instanceName || plNode.label);
    if (plNode.type === 'complex_mult' && !drivenCmpyPortB.has(plNode.id)) {
      const tag = ++constIdx;
      const cOne = `c_cm${tag}_bv`;
      const cData = `c_cm${tag}_bd`;
      dynamicWireLines.push(
        `create_bd_cell -type ip -vlnv xilinx.com:ip:xlconstant:1.1 ${cOne}`,
        `set_property -dict [list CONFIG.CONST_WIDTH {1} CONFIG.CONST_VAL {1}] [get_bd_cells ${cOne}]`,
        `safe_connect_net ${cOne}/dout ${inst}/s_axis_b_tvalid`,
        `create_bd_cell -type ip -vlnv xilinx.com:ip:xlconstant:1.1 ${cData}`,
        `set_property -dict [list CONFIG.CONST_WIDTH {32} CONFIG.CONST_VAL {0x00004000}] [get_bd_cells ${cData}]`,
        `safe_connect_net ${cData}/dout ${inst}/s_axis_b_tdata`
      );
    } else if (plNode.type === 'ila_probe' && !ilaNodesWithAxiStream.has(plNode.id)) {
      dynamicWireLines.push(`safe_connect_net processing_system7_0/FCLK_RESET0_N ${inst}/probe0`);
    } else if (plNode.type === 'fft_pl_ip') {
      // xfft:9.1 requires S_AXIS_CONFIG valid=1 and FWD_INV bit[0]=1 (Forward FFT),
      // plus conservative PG109 SCALE_SCH bits above bit[0] to prevent overflow into CORDIC.
      const xfftLen = clampPow2(plNode.config?.fftSize, 8, 8192, 2048);
      const log2N = Math.round(Math.log2(xfftLen));
      const pairs = Math.ceil(log2N / 2);
      const oddTopStage = log2N % 2 === 1;
      let scaleSch = 0;
      for (let p = 0; p < pairs; p++) {
        const shift = p === pairs - 1 && oddTopStage ? 1 : p === 0 ? 3 : 2;
        scaleSch |= (shift & 0x3) << (p * 2);
      }
      const cfgVal = (scaleSch << 1) | 1; // bit[0] = FWD_INV = 1 (Forward FFT)
      const cfgHex = `0x${cfgVal.toString(16)}`;
      const tag = ++constIdx;
      const cfgVld = `c_fft${tag}_cv`;
      const cfgDat = `c_fft${tag}_cd`;
      dynamicWireLines.push(
        `# xfft:9.1 Forward FFT (${xfftLen}-pt): FWD_INV=1, SCALE_SCH=0x${scaleSch.toString(16)} -> ${cfgHex}`,
        `create_bd_cell -type ip -vlnv xilinx.com:ip:xlconstant:1.1 ${cfgVld}`,
        `set_property -dict [list CONFIG.CONST_WIDTH {1} CONFIG.CONST_VAL {1}] [get_bd_cells ${cfgVld}]`,
        `safe_connect_net ${cfgVld}/dout ${inst}/s_axis_config_tvalid`,
        `set ${inst}_cfg_pin [get_bd_pins -quiet ${inst}/s_axis_config_tdata]`,
        `if {$${inst}_cfg_pin ne ""} {`,
        `    set ${inst}_cfg_w [expr {[get_property LEFT $${inst}_cfg_pin] - [get_property RIGHT $${inst}_cfg_pin] + 1}]`,
        `    create_bd_cell -type ip -vlnv xilinx.com:ip:xlconstant:1.1 ${cfgDat}`,
        `    set_property -dict [list CONFIG.CONST_WIDTH $${inst}_cfg_w CONFIG.CONST_VAL {${cfgHex}}] [get_bd_cells ${cfgDat}]`,
        `    connect_bd_net [get_bd_pins ${cfgDat}/dout] $${inst}_cfg_pin`,
        `}`
      );
    }

    // Check required AXI4-Stream slave pins left unconnected so validate_bd_design never hits [BD 41-759]
    const targetHandle =
      plNode.type === 'complex_mult'
        ? 's_axis_a'
        : plNode.type === 'dma_controller'
        ? 's_axis_s2mm'
        : plNode.type === 'axi_vdma'
        ? vdmaModeById.get(plNode.id)?.s2mm
          ? 's_axis_s2mm'
          : ''
        : 's_axis';
    const reqTargetPin = targetHandle
      ? resolveBdEdgePins(plNode, targetHandle, 'target', ilaNodesWithAxiStream.has(plNode.id))
      : null;
    if (reqTargetPin?.kind === 'intf' && !drivenStreamTargets.has(reqTargetPin.path)) {
      const [cInst, intfName] = reqTargetPin.path.split('/');
      if (intfName && intfName !== 'S_AXI') {
        const sigPrefix = intfName.toLowerCase();
        floatingAxisTargets.push({ pinBase: `${cInst}/${sigPrefix}` });
      }
    }
  }

  if (floatingAxisTargets.length > 0) {
    dynamicWireLines.push(
      `create_bd_cell -type ip -vlnv xilinx.com:ip:xlconstant:1.1 const_axis_zero_1b`,
      `set_property -dict [list CONFIG.CONST_WIDTH {1} CONFIG.CONST_VAL {0}] [get_bd_cells const_axis_zero_1b]`,
      `create_bd_cell -type ip -vlnv xilinx.com:ip:xlconstant:1.1 const_axis_zero_32b`,
      `set_property -dict [list CONFIG.CONST_WIDTH {32} CONFIG.CONST_VAL {0}] [get_bd_cells const_axis_zero_32b]`
    );
    for (const ft of floatingAxisTargets) {
      dynamicWireLines.push(
        `safe_connect_net const_axis_zero_1b/dout ${ft.pinBase}_tvalid`,
        `safe_connect_net const_axis_zero_32b/dout ${ft.pinBase}_tdata`,
        `safe_connect_net const_axis_zero_1b/dout ${ft.pinBase}_tlast`
      );
    }
  }

  // Resolve all AXI-Lite Slave cells (Custom AXI4-Lite RTL + Xilinx Catalog IP)
  const getAxiSlaveIntf = (node: SchematicNode): string | null => {
    const inst = sanitizeId(node.instanceName || node.label);
    if (hasCustomRtlAxiLite(node.type)) {
      return `${inst}/S_AXI`;
    }
    switch (node.type) {
      case 'dma_controller':
      case 'axi_vdma':
        return `${inst}/S_AXI_LITE`;
      case 'xadc_wiz':
        return `${inst}/s_axi_lite`;
      case 'i2s_rx':
      case 'i2s_tx':
        return `${inst}/S_AXI_CTRL`;
      case 'axi_qspi':
        return `${inst}/AXI_LITE`;
      case 'axi_iic':
      case 'axi_uartlite':
      case 'gpio_pin':
        return `${inst}/S_AXI`;
      default:
        return null;
    }
  };

  const axiSlaveCells = instantiatedPlNodes
    .map((n) => ({ node: n, intf: getAxiSlaveIntf(n), inst: sanitizeId(n.instanceName || n.label) }))
    .filter((x): x is { node: SchematicNode; intf: string; inst: string } => Boolean(x.intf));

  const gp0InterconnectLines: string[] = [];
  if (axiSlaveCells.length > 0) {
    gp0InterconnectLines.push(
      `# Wire PS7 M_AXI_GP0 -> ps7_0_axi_periph -> ${axiSlaveCells.length} PL AXI-Lite Slave(s)`,
      `proc connect_pl_axi_slave {m_axi cell_inst preferred_pin} {`,
      `    set target_pin [get_bd_intf_pins -quiet $preferred_pin]`,
      `    if {$target_pin eq ""} { set target_pin [get_bd_intf_pins -quiet "$cell_inst/S_AXI_LITE"] }`,
      `    if {$target_pin eq ""} { set target_pin [get_bd_intf_pins -quiet "$cell_inst/s_axi_lite"] }`,
      `    if {$target_pin eq ""} { set target_pin [get_bd_intf_pins -quiet "$cell_inst/AXI_LITE"] }`,
      `    if {$target_pin eq ""} { set target_pin [get_bd_intf_pins -quiet "$cell_inst/S_AXI_CTRL"] }`,
      `    if {$target_pin eq ""} { set target_pin [get_bd_intf_pins -quiet "$cell_inst/S_AXI"] }`,
      `    if {$target_pin ne ""} { connect_bd_intf_net [get_bd_intf_pins $m_axi] $target_pin }`,
      `}`,
      `connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins ps7_0_axi_periph/ACLK]`,
      `connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins ps7_0_axi_periph/S00_ACLK]`,
      `connect_bd_net [get_bd_pins rst_ps7_0_${ps7FclkMhz}M/interconnect_aresetn] [get_bd_pins ps7_0_axi_periph/ARESETN]`,
      `connect_bd_net [get_bd_pins rst_ps7_0_${ps7FclkMhz}M/peripheral_aresetn] [get_bd_pins ps7_0_axi_periph/S00_ARESETN]`,
      `connect_bd_intf_net [get_bd_intf_pins processing_system7_0/M_AXI_GP0] [get_bd_intf_pins ps7_0_axi_periph/S00_AXI]`
    );
    axiSlaveCells.forEach((cell, idx) => {
      const mIdx = String(idx).padStart(2, '0');
      const slaveDom =
        cell.node.type === 'i2s_rx' || cell.node.type === 'i2s_tx'
          ? fclkDomain
          : cellDomainById.get(cell.node.id) || fclkDomain;
      gp0InterconnectLines.push(
        `connect_bd_net [get_bd_pins ${slaveDom.clkNet}] [get_bd_pins ps7_0_axi_periph/M${mIdx}_ACLK]`,
        `connect_bd_net [get_bd_pins ${slaveDom.rstNet}] [get_bd_pins ps7_0_axi_periph/M${mIdx}_ARESETN]`,
        `connect_pl_axi_slave "ps7_0_axi_periph/M${mIdx}_AXI" "${cell.inst}" "${cell.intf}"`
      );
    });
  }

  // Wire single or multiple HP0 DMA/VDMA masters safely
  if (hp0Masters.length === 1) {
    const ownerNode = instantiatedPlNodes.find(
      (n) => hp0Masters[0].startsWith(`${sanitizeId(n.instanceName || n.label)}/`)
    );
    const ownerDom = (ownerNode && cellDomainById.get(ownerNode.id)) || fclkDomain;
    if (ownerDom.clkNet === fclkDomain.clkNet) {
      // Zynq-7000 S_AXI_HP0 is AXI3 while AXI DMA masters are AXI4; SmartConnect converts protocol & width cleanly.
      dynamicWireLines.push(
        `create_bd_cell -type ip -vlnv xilinx.com:ip:smartconnect:1.0 axi_mem_smc`,
        `set_property -dict [list CONFIG.NUM_SI {1} CONFIG.NUM_MI {1}] [get_bd_cells axi_mem_smc]`,
        `connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins axi_mem_smc/aclk]`,
        `connect_bd_net [get_bd_pins rst_ps7_0_${ps7FclkMhz}M/peripheral_aresetn] [get_bd_pins axi_mem_smc/aresetn]`,
        `connect_bd_intf_net [get_bd_intf_pins ${hp0Masters[0]}] [get_bd_intf_pins axi_mem_smc/S00_AXI]`,
        `connect_bd_intf_net [get_bd_intf_pins axi_mem_smc/M00_AXI] [get_bd_intf_pins processing_system7_0/S_AXI_HP0]`
      );
    } else {
      dynamicWireLines.push(
        `create_bd_cell -type ip -vlnv xilinx.com:ip:axi_interconnect:2.1 axi_mem_intercon`,
        `set_property -dict [list CONFIG.NUM_SI {1} CONFIG.NUM_MI {1}] [get_bd_cells axi_mem_intercon]`,
        `connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins axi_mem_intercon/ACLK]`,
        `connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins axi_mem_intercon/M00_ACLK]`,
        `connect_bd_net [get_bd_pins ${ownerDom.clkNet}] [get_bd_pins axi_mem_intercon/S00_ACLK]`,
        `connect_bd_net [get_bd_pins rst_ps7_0_${ps7FclkMhz}M/interconnect_aresetn] [get_bd_pins axi_mem_intercon/ARESETN]`,
        `connect_bd_net [get_bd_pins rst_ps7_0_${ps7FclkMhz}M/peripheral_aresetn] [get_bd_pins axi_mem_intercon/M00_ARESETN]`,
        `connect_bd_net [get_bd_pins ${ownerDom.rstNet}] [get_bd_pins axi_mem_intercon/S00_ARESETN]`,
        `connect_bd_intf_net [get_bd_intf_pins ${hp0Masters[0]}] [get_bd_intf_pins axi_mem_intercon/S00_AXI]`,
        `connect_bd_intf_net [get_bd_intf_pins axi_mem_intercon/M00_AXI] [get_bd_intf_pins processing_system7_0/S_AXI_HP0]`
      );
    }
  } else if (hp0Masters.length > 1) {
    dynamicWireLines.push(
      `create_bd_cell -type ip -vlnv xilinx.com:ip:axi_interconnect:2.1 axi_mem_intercon`,
      `set_property -dict [list CONFIG.NUM_SI {${hp0Masters.length}} CONFIG.NUM_MI {1}] [get_bd_cells axi_mem_intercon]`,
      `connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins axi_mem_intercon/ACLK]`,
      `connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins axi_mem_intercon/M00_ACLK]`,
      `connect_bd_net [get_bd_pins rst_ps7_0_${ps7FclkMhz}M/interconnect_aresetn] [get_bd_pins axi_mem_intercon/ARESETN]`,
      `connect_bd_net [get_bd_pins rst_ps7_0_${ps7FclkMhz}M/peripheral_aresetn] [get_bd_pins axi_mem_intercon/M00_ARESETN]`,
      ...hp0Masters.flatMap((mPath, i) => {
        const sIdx = String(i).padStart(2, '0');
        const ownerNode = instantiatedPlNodes.find((n) =>
          mPath.startsWith(`${sanitizeId(n.instanceName || n.label)}/`)
        );
        const ownerDom = (ownerNode && cellDomainById.get(ownerNode.id)) || fclkDomain;
        return [
          `connect_bd_net [get_bd_pins ${ownerDom.clkNet}] [get_bd_pins axi_mem_intercon/S${sIdx}_ACLK]`,
          `connect_bd_net [get_bd_pins ${ownerDom.rstNet}] [get_bd_pins axi_mem_intercon/S${sIdx}_ARESETN]`,
          `connect_bd_intf_net [get_bd_intf_pins ${mPath}] [get_bd_intf_pins axi_mem_intercon/S${sIdx}_AXI]`,
        ];
      }),
      `connect_bd_intf_net [get_bd_intf_pins axi_mem_intercon/M00_AXI] [get_bd_intf_pins processing_system7_0/S_AXI_HP0]`
    );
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

  // Dynamic AXI address assignments (set 4K range for custom RTL so 16K-spaced blocks never overlap)
  const usedOffsets = new Set<string>();
  const addressAssignments = axiSlaveCells
    .filter((c) => Boolean(c.node.config?.baseAddress))
    .map((c) => {
      const addr = String(c.node.config.baseAddress);
      if (usedOffsets.has(addr)) return `# Skipping duplicate offset ${addr} for ${c.inst} (auto-assigned)`;
      usedOffsets.add(addr);
      const isCustom = hasCustomRtlAxiLite(c.node.type);
      return `foreach seg [get_bd_addr_segs -of_objects [get_bd_addr_spaces processing_system7_0/Data] "*${c.inst}*"] {
    ${isCustom ? 'catch { set_property range 4K $seg }' : ''}
    catch { set_property offset ${addr} $seg }
}`;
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

# Use up to 4 CPU threads (child synth_1/impl_1 runs read vivado_threads.tcl)
set_param general.maxThreads 4
set threads_tcl [open "./vivado_threads.tcl" w]
puts $threads_tcl "set_param general.maxThreads 4"
close $threads_tcl

create_project $proj_name ./vivado_proj -part $part_name -force

# 0. Import Synthesizable Verilog RTL Sources for Custom PL Modules
${rtlAddCommands}

create_bd_design "design_1"

proc safe_connect_net {src_pin dst_pin} {
    set s [get_bd_pins -quiet $src_pin]
    set d [get_bd_pins -quiet $dst_pin]
    if {$s ne "" && $d ne ""} {
        connect_bd_net $s $d
    }
}

# 1. Zynq-7000 Processing System (EBAZ4205 16-bit DDR3 256MB + 33.333MHz PS_CLK + MIO + EMIO)
create_bd_cell -type ip -vlnv xilinx.com:ip:processing_system7:5.5 processing_system7_0
set_property -dict [list \\
  CONFIG.PCW_CRYSTAL_PERIPHERAL_FREQMHZ {33.333333} \\
  CONFIG.PCW_PRESET_BANK0_VOLTAGE {LVCMOS 3.3V} \\
  CONFIG.PCW_PRESET_BANK1_VOLTAGE {LVCMOS 3.3V} \\
  CONFIG.PCW_EN_CLK0_PORT {1} \\
  CONFIG.PCW_EN_RST0_PORT {1} \\
  CONFIG.PCW_FPGA_FCLK0_ENABLE {1} \\
  CONFIG.PCW_FPGA0_PERIPHERAL_FREQMHZ {${ps7FclkMhz}} \\
  CONFIG.PCW_USE_S_AXI_HP0 {${hasHpDma ? 1 : 0}} \\
  CONFIG.PCW_USE_FABRIC_INTERRUPT {${irqSources.length > 0 ? 1 : 0}} \\
  CONFIG.PCW_IRQ_F2P_INTR {${irqSources.length > 0 ? 1 : 0}} \\
  CONFIG.PCW_EN_ENET0 {1} \\
  CONFIG.PCW_ENET0_PERIPHERAL_ENABLE {1} \\
  CONFIG.PCW_ENET0_ENET0_IO {EMIO} \\
  CONFIG.PCW_ENET0_GRP_MDIO_ENABLE {1} \\
  CONFIG.PCW_ENET0_GRP_MDIO_IO {EMIO} \\
  CONFIG.PCW_SD0_PERIPHERAL_ENABLE {1} \\
  CONFIG.PCW_SD0_SD0_IO {MIO 40 .. 45} \\
  CONFIG.PCW_I2C0_PERIPHERAL_ENABLE {${hasRtcI2cPs ? 1 : 0}} \\
  CONFIG.PCW_I2C0_I2C0_IO {MIO 26 .. 27} \\
  CONFIG.PCW_EN_UART1 {1} \\
  CONFIG.PCW_UART1_PERIPHERAL_ENABLE {1} \\
  CONFIG.PCW_UART1_UART1_IO {MIO 24 .. 25} \\
  CONFIG.PCW_UART1_BAUD_RATE {115200} \\
  CONFIG.PCW_UART_PERIPHERAL_FREQMHZ {100} \\
  CONFIG.PCW_UIPARAM_DDR_ENABLE {1} \\
  CONFIG.PCW_UIPARAM_DDR_PARTNO {MT41K128M16JT-125} \\
  CONFIG.PCW_UIPARAM_DDR_BUS_WIDTH {16 Bit} \\
  CONFIG.PCW_UIPARAM_DDR_DRAM_WIDTH {16 Bits} \\
] [get_bd_cells processing_system7_0]

# 2. AXI Interconnect & Processor System Reset
create_bd_cell -type ip -vlnv xilinx.com:ip:proc_sys_reset:5.0 rst_ps7_0_${ps7FclkMhz}M
${
  axiSlaveCells.length > 0
    ? `create_bd_cell -type ip -vlnv xilinx.com:ip:axi_interconnect:2.1 ps7_0_axi_periph
set_property -dict [list CONFIG.NUM_SI {1} CONFIG.NUM_MI {${axiSlaveCells.length}}] [get_bd_cells ps7_0_axi_periph]`
    : `# No AXI-Lite slaves present; ps7_0_axi_periph omitted`
}

# 3. PL Bitstream IP Blocks & Custom Verilog RTL Modules (${instantiatedPlNodes.length} PL cells)
${plIpTcl || '# No custom PL IP cells configured'}
${extraResetCells.length > 0 ? '\n# Secondary PL Clock Domain Reset Synchronizers\n' + extraResetCells.join('\n') : ''}

# 4. PS-Only Nodes (Implemented in FreeRTOS Firmware — 0 PL LUTs / Excluded from Bitstream)
${psSummaryComments}

# 5. Clock, Reset, AXI GP0/HP0 & Dynamic Schematic Net Wiring (${edges.length} schematic nets)
connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins processing_system7_0/M_AXI_GP0_ACLK]
${hasHpDma ? 'connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins processing_system7_0/S_AXI_HP0_ACLK]' : '# S_AXI_HP0 idle (no PL DMA engine active)'}
connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK0] [get_bd_pins rst_ps7_0_${ps7FclkMhz}M/slowest_sync_clk]
connect_bd_net [get_bd_pins processing_system7_0/FCLK_RESET0_N] [get_bd_pins rst_ps7_0_${ps7FclkMhz}M/ext_reset_in]
${clkResetLines.join('\n')}
${gp0InterconnectLines.join('\n')}
${dynamicWireLines.join('\n')}

# 6. External Top-Level Ports (1-to-1 aligned with ebaz4205.xdc)
${extPlan.tclLines.join('\n') || '# No external custom ports declared'}

# 7. Memory-Mapped AXI Base Address Assignments (${axiSlaveCells.length} PL peripherals)
assign_bd_address
${addressAssignments || '# All PL IP cores are AXI-Stream / non-MMIO'}

# 8. Constraints, HDL Wrapper, Bitstream & XSA Export
add_files -fileset constrs_1 -norecurse ./ebaz4205.xdc
${
  plNodes.some((n) => n.type === 'emio_gmii')
    ? `# Allow EBAZ4205 PHY TX clock on SRCC_N pin U15 to route without Place 30-574 error during impl
set emio_impl_xdc [open "./emio_eth_impl.xdc" w]
puts $emio_impl_xdc "set_property CLOCK_DEDICATED_ROUTE FALSE [get_nets -hierarchical -filter {NAME =~ *phy_tx_clk_IBUF*}]"
close $emio_impl_xdc
add_files -fileset constrs_1 -norecurse ./emio_eth_impl.xdc
set_property USED_IN {implementation} [get_files ./emio_eth_impl.xdc]`
    : ''
}
set wrapper_files [make_wrapper -files [get_files -quiet "*design_1.bd"] -top]
add_files -norecurse $wrapper_files
set_property top design_1_wrapper [current_fileset]
update_compile_order -fileset sources_1

validate_bd_design
save_bd_design
file mkdir ./build
set bd_ok_fp [open "./build/.bd_ready" w]
puts $bd_ok_fp "ready"
close $bd_ok_fp

set_property STEPS.SYNTH_DESIGN.TCL.PRE [file normalize ./vivado_threads.tcl] [get_runs synth_1]
set_property STEPS.OPT_DESIGN.TCL.PRE [file normalize ./vivado_threads.tcl] [get_runs impl_1]
catch { set_property AUTO_INCREMENTAL_CHECKPOINT 1 [get_runs synth_1] }
catch { set_property AUTO_INCREMENTAL_CHECKPOINT 1 [get_runs impl_1] }

launch_runs synth_1 -jobs 4
wait_on_run synth_1
if {[get_property PROGRESS [get_runs synth_1]] != "100%"} {
    error "Vivado synth_1 did not complete (status: [get_property STATUS [get_runs synth_1]])."
}

launch_runs impl_1 -to_step write_bitstream -jobs 4
wait_on_run impl_1
if {[get_property PROGRESS [get_runs impl_1]] != "100%"} {
    error "Vivado impl_1/write_bitstream did not complete (status: [get_property STATUS [get_runs impl_1]])."
}

set gen_bit "./vivado_proj/$proj_name.runs/impl_1/design_1_wrapper.bit"
if {![file exists $gen_bit]} {
    error "Bitstream missing after impl_1: $gen_bit"
}

file mkdir ./build
catch { file delete -force ./build/${projSafe}.bit }
catch { file delete -force ./build/${projSafe}.xsa }
catch { file delete -force ./build/${projSafe}.ltx }
set routed_dcp "./vivado_proj/$proj_name.runs/impl_1/design_1_wrapper_routed.dcp"
if {[file exists $routed_dcp]} {
    catch { file copy -force $routed_dcp ./build/last_routed.dcp }
}
file copy -force $gen_bit ./build/${projSafe}.bit
write_hw_platform -fixed -include_bit -force -file ./build/${projSafe}.xsa
# Export ILA debug probes (.ltx) whenever debug cores are present in the routed design
set gen_ltx "./vivado_proj/$proj_name.runs/impl_1/design_1_wrapper.ltx"
if {[file exists $gen_ltx]} {
    catch { file copy -force $gen_ltx ./build/${projSafe}.ltx }
    puts "ZYNQ Programmable Studio: Debug probes ./build/${projSafe}.ltx copied from impl_1."
} else {
    if {[catch {
        open_run impl_1
        if {[llength [get_debug_cores -quiet]] > 0} {
            write_debug_probes -force ./build/${projSafe}.ltx
            puts "ZYNQ Programmable Studio: Debug probes ./build/${projSafe}.ltx exported."
        }
    } ltx_err]} {
        puts "WARN: Optional .ltx export skipped: $ltx_err"
    }
}
puts "ZYNQ Programmable Studio: Bitstream ./build/${projSafe}.bit and XSA exported successfully."
`;
}

export function generateXdc(
  pins: PinMapping[],
  project: ProjectRecord,
  nodes: SchematicNode[] = []
): string {
  const ps7FclkMhz = Math.min(200, Math.max(10, Math.round(Number(project.clockFreqMhz) || 50)));
  const extPlan = buildExternalPortAndXdcPlan(project, nodes, pins, ps7FclkMhz);
  return extPlan.xdcLines.join('\n');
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
  const plFftNode = plNodes.find((n) => n.type === 'fft_pl_ip');
  const firNode = plNodes.find((n) => n.type === 'fir_filter');
  const clkNode = nodes.find((n) => n.type === 'clock_gen');

  const dmaBase = dmaNode?.config?.baseAddress || vdmaNode?.config?.baseAddress || '0x40400000';
  const cmaBase = extractSafeCmaHex(bufNode?.config?.baseAddress || fftNode?.config?.dmaHeap, '0x08000000');
  const rawFftSize = Number(plFftNode?.config?.fftSize || fftNode?.config?.fftSize || 1024);
  const fftSize = [256, 512, 1024, 2048, 4096, 8192].reduce((a, b) =>
    Math.abs(b - rawFftSize) < Math.abs(a - rawFftSize) ? b : a
  );
  const bufferSize = Number(dmaNode?.config?.bufferSize || bufNode?.config?.bufferSize || 65536);
  const burstLen = Number(dmaNode?.config?.burstLength || 16);
  const firTaps = Number(firNode?.config?.taps || 128);
  const clkMhz = Number(clkNode?.config?.clockFreqMhz ?? project.clockFreqMhz) || 50;

  const {
    plInitLines,
    plPollLines,
    psInitLines,
    psStepLines,
    irqAckLines,
    driverDecls,
    driverIncludes,
  } = generateDriverAndBundleCollection(project, nodes, pins);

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

  const fftHelperBlock = fftNode
    ? `/* Self-contained Radix-2 Cooley-Tukey Complex FFT (compiled with Cortex-A9 NEON FPU) */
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
`
    : '';

  return `// ${project.name}.c — Self-Contained FreeRTOS Firmware for EBAZ4205 (Zynq-7010, 256MB DDR3)
// Active Pins: ${activePinsComment || 'Default MIO/PL_XTAL'}
// Architecture: ${plNodes.length} PL Bitstream IP/RTL blocks (with Vitis C Drivers) | ${psNodes.length} PS Cortex-A9 Tasks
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
#include "xil_exception.h"
#include "xil_io.h"
#include "xil_mmu.h"
#include "xil_printf.h"
${driverIncludes.join('\n')}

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

/* JTAG Flight Recorder — readable directly via XSCT mrd even if UART1 is dead or miswired */
#define ZFRC_MAGIC         0x5A465243U /* "ZFRC" */
#define ZFRC_VERSION       1U
#define ZFRC_LOG_BYTES     3072U
#define DBG_STAGE_BOOT     0x10U
#define DBG_STAGE_MMU_OK   0x20U
#define DBG_STAGE_PL_INIT  0x30U
#define DBG_STAGE_PS_INIT  0x40U
#define DBG_STAGE_TASK     0x50U
#define DBG_STAGE_SCHED    0x60U
#define DBG_STAGE_IRQ_ON   0x70U
#define DBG_STAGE_LOOP     0x80U

typedef struct {
    volatile uint32_t magic;
    volatile uint32_t version;
    volatile uint32_t stage;
    volatile uint32_t last_err;
    volatile uint32_t irq_count;
    volatile uint32_t loop_count;
    volatile uint32_t cma_word0;
    volatile uint32_t cma_word1;
    volatile uint32_t cma_base;
    volatile uint32_t dma_base;
    volatile uint32_t write_idx;
    volatile uint32_t wrapped;
    char log_buf[ZFRC_LOG_BYTES];
} ZynqFlightRecorder_t;

volatile ZynqFlightRecorder_t g_zynq_flight_rec __attribute__((aligned(64))) = { 0 };

void vZynqDbgLog(const char *msg) {
    if (!msg) return;
    if (g_zynq_flight_rec.magic != ZFRC_MAGIC) {
        g_zynq_flight_rec.magic = ZFRC_MAGIC;
        g_zynq_flight_rec.version = ZFRC_VERSION;
        g_zynq_flight_rec.cma_base = CMA_MEM_BASE;
        g_zynq_flight_rec.dma_base = DMA_BASE_ADDR;
    }
    uint32_t idx = g_zynq_flight_rec.write_idx;
    while (*msg) {
        g_zynq_flight_rec.log_buf[idx] = *msg++;
        idx++;
        if (idx >= ZFRC_LOG_BYTES) {
            idx = 0U;
            g_zynq_flight_rec.wrapped = 1U;
        }
    }
    g_zynq_flight_rec.log_buf[idx] = '\\0';
    g_zynq_flight_rec.write_idx = idx;
}

void vZynqDbgStage(uint32_t stage, uint32_t err_code) {
    if (g_zynq_flight_rec.magic != ZFRC_MAGIC) {
        g_zynq_flight_rec.magic = ZFRC_MAGIC;
        g_zynq_flight_rec.version = ZFRC_VERSION;
        g_zynq_flight_rec.cma_base = CMA_MEM_BASE;
        g_zynq_flight_rec.dma_base = DMA_BASE_ADDR;
    }
    g_zynq_flight_rec.stage = stage;
    if (err_code != 0U) {
        g_zynq_flight_rec.last_err = err_code;
    }
}
${driverDecls.join('\n')}

${fftHelperBlock}
void vPL_IRQ_F2P_Handler(void *CallbackRef) {
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    (void)CallbackRef;
    ulIrqCount++;
    g_zynq_flight_rec.irq_count = ulIrqCount;
${irqAckLines.length > 0 ? irqAckLines.join('\n') : '    /* No explicit PL level-IRQ ack registers registered */'}
    if (xMainWorkerHandle != NULL) {
        vTaskNotifyGiveFromISR(xMainWorkerHandle, &xHigherPriorityTaskWoken);
    }
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}

void vZynqFlow_WorkerTask(void *pvParameters) {
${fftNode || !plFftNode ? '    static float work_buf[FFT_SIZE];\n' : ''}    (void)pvParameters;

    // Register PL->PS IRQ handler inside FreeRTOS task context so vTaskStartScheduler()
    // GIC setup does not overwrite our IRQ_F2P handler registration.
#ifdef XPS_FPGA0_INT_ID
    xPortInstallInterruptHandler(XPS_FPGA0_INT_ID, (Xil_ExceptionHandler)vPL_IRQ_F2P_Handler, NULL);
    vPortEnableInterrupt(XPS_FPGA0_INT_ID);
#endif
    vZynqDbgStage(DBG_STAGE_IRQ_ON, 0U);
    vZynqDbgLog("[DBG] WorkerTask active, IRQ_F2P enabled\\r\\n");

    TickType_t xLastHbTick = xTaskGetTickCount();
    while (1) {
        g_zynq_flight_rec.loop_count++;
${plPollLines.join('\n')}
        ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(50));
        Xil_DCacheInvalidateRange(CMA_MEM_BASE, DMA_BUF_BYTES);
        ${
          fftNode
            ? `vRadix2ComplexFftMag((const int16_t *)(uintptr_t)CMA_MEM_BASE, work_buf, FFT_SIZE);`
            : plFftNode
            ? `/* PL hardware xfft:9.1 + CORDIC writes FFT magnitude bins directly to CMA_MEM_BASE */`
            : `memcpy(work_buf, (const void *)(uintptr_t)CMA_MEM_BASE, (DMA_BUF_BYTES < sizeof(work_buf)) ? DMA_BUF_BYTES : sizeof(work_buf));`
        }
${psStepLines.join('\n')}
        const volatile uint32_t *cmaPreview = (const volatile uint32_t *)(uintptr_t)CMA_MEM_BASE;
        g_zynq_flight_rec.cma_word0 = cmaPreview[0];
        g_zynq_flight_rec.cma_word1 = cmaPreview[1];
        g_zynq_flight_rec.irq_count = ulIrqCount;
        vZynqDbgStage(DBG_STAGE_LOOP, 0U);
        if ((xTaskGetTickCount() - xLastHbTick) >= pdMS_TO_TICKS(2000)) {
            xLastHbTick = xTaskGetTickCount();
            xil_printf("[HB] alive irq=%lu cma[0]=0x%08lx cma[1]=0x%08lx\\r\\n",
                       (unsigned long)ulIrqCount,
                       (unsigned long)cmaPreview[0],
                       (unsigned long)cmaPreview[1]);
        }
    }
}

void vSetupHardware(void) {
    // Mark full CMA buffer region inside 256MB DDR3 (0x08000000..0x0FFFFFFF) non-cacheable in MMU TLB
    for (uint32_t off = 0U; off < DMA_BUF_BYTES; off += 0x00100000U) {
        if ((CMA_MEM_BASE + off) < 0x10000000U) {
            Xil_SetTlbAttributes(CMA_MEM_BASE + off, 0x14de2);
        }
    }
    vZynqDbgStage(DBG_STAGE_MMU_OK, 0U);
    vZynqDbgLog("[DBG] MMU CMA non-cacheable OK\\r\\n");
    vZynqDbgStage(DBG_STAGE_PL_INIT, 0U);
${plInitLines.join('\n')}
    vZynqDbgStage(DBG_STAGE_PS_INIT, 0U);
${psInitLines.join('\n')}
}

int main(void) {
    vZynqDbgStage(DBG_STAGE_BOOT, 0U);
    vZynqDbgLog("[BOOT] ${sanitizeId(project.name)} (EBAZ4205 XC7Z010 FreeRTOS)\\r\\n");
    xil_printf("\\r\\n========================================\\r\\n");
    xil_printf("[BOOT] ${sanitizeId(project.name)} (EBAZ4205 XC7Z010 FreeRTOS)\\r\\n");
    xil_printf("[UART] PS7 UART1 MIO24=TX, MIO25=RX @ 115200 8N1\\r\\n");
    xil_printf("[CFG ] PL_CLK=%d MHz | FFT=%d | CMA=0x%08lx (%u B)\\r\\n",
               PL_CLOCK_MHZ, FFT_SIZE, (unsigned long)CMA_MEM_BASE, (unsigned)DMA_BUF_BYTES);
    xil_printf("========================================\\r\\n");
    vSetupHardware();
    xTaskCreate(vZynqFlow_WorkerTask, "${sanitizeId(project.name)}_Task", 2048, NULL, 3, &xMainWorkerHandle);
    vZynqDbgStage(DBG_STAGE_TASK, 0U);
    vZynqDbgLog("[BOOT] Starting FreeRTOS scheduler...\\r\\n");
    xil_printf("[BOOT] Starting FreeRTOS scheduler...\\r\\n");
    vZynqDbgStage(DBG_STAGE_SCHED, 0U);
    vTaskStartScheduler();
    for (;;);
}
`;
}

export function generateVitisTcl(
  project: ProjectRecord,
  nodes: SchematicNode[] = []
): string {
  const projSafe = sanitizeId(project.name);
  const plNodes = nodes.filter((n) => getNodeDomain(n) === 'pl');
  const psNodes = nodes.filter((n) => getNodeDomain(n) === 'ps');
  const hasEth = plNodes.some((n) => n.type === 'emio_gmii') || psNodes.some((n) => n.type === 'ps_lwip');
  const hasSd = psNodes.some((n) => n.type === 'ps_sd_fatfs');

  return `# ==============================================================================
# ZYNQ Programmable Studio — Vitis / XSCT FreeRTOS + BOOT.BIN Build Script
# Project: ${project.name} | Board: EBAZ4205 (ps7_cortexa9_0)
# ==============================================================================

set proj_name "${projSafe}"
if {[file exists ./vitis_ws]} {
    if {[catch {file delete -force ./vitis_ws} del_err]} {
        error "Cannot clean ./vitis_ws (close any Vitis/XSCT handle locking files on Windows): $del_err"
    }
}
file mkdir ./vitis_ws
file mkdir ./build

set xsa_abs [file normalize "./build/${projSafe}.xsa"]
set ws_abs  [file normalize "./vitis_ws"]

setws $ws_abs
platform create -name "ebaz4205_hw" -hw $xsa_abs -proc ps7_cortexa9_0 -os freertos10_xilinx -out $ws_abs
platform active "ebaz4205_hw"

domain active "freertos10_xilinx_domain"
${hasEth ? 'if {[catch {bsp setlib -name lwip220}]} { catch {bsp setlib -name lwip211} }\ncatch { bsp config api_mode SOCKET_API }\ncatch { bsp config lwip_dhcp true }\ncatch { bsp config dhcp_does_arp_check false }' : '# lwIP omitted (no Ethernet node in schematic)'}
${hasSd ? 'catch { bsp setlib -name xilffs }' : '# xilffs omitted (no SD FatFs node in schematic)'}
bsp config stdin "ps7_uart_1"
bsp config stdout "ps7_uart_1"
platform generate

catch { file copy -force "./vitis_ws/ebaz4205_hw/export/ebaz4205_hw/sw/ebaz4205_hw/boot/fsbl.elf" "./build/fsbl.elf" }

# Generate bootgen BIF for microSD / NAND BOOT.BIN
set bif_fp [open "./build/boot.bif" w]
puts $bif_fp "the_ROM_image:"
puts $bif_fp "{"
puts $bif_fp {  [bootloader] ./build/fsbl.elf}
puts $bif_fp "  ./build/${projSafe}.bit"
puts $bif_fp "  ./build/ebaz_freertos.elf"
puts $bif_fp "}"
close $bif_fp

# Note: Application compilation runs directly via Vitis arm-none-eabi-gcc against the
# generated BSP (avoids deprecated Vitis 2025.2 xsct 'app create'/rdi_vitis hangs).
puts "ZYNQ Programmable Studio: Vitis FreeRTOS BSP generated cleanly."
exit 0
`;
}

function parseJtagTarget(jtagServer?: string): {
  xsctUrl: string;
  hwHostPort: string;
  isAuto: boolean;
  isLoopback: boolean;
} {
  const raw = (jtagServer || 'tcp:127.0.0.1:3121').trim();
  if (!raw || /^(auto|local)$/i.test(raw)) {
    return {
      xsctUrl: 'auto',
      hwHostPort: 'auto',
      isAuto: true,
      isLoopback: true,
    };
  }
  const stripped = raw.replace(/^tcp:\/\//i, '').replace(/^tcp:/i, '');
  const withPort = stripped.includes(':') ? stripped : `${stripped}:3121`;
  const host = withPort.split(':')[0]?.toLowerCase() || '127.0.0.1';
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  return {
    xsctUrl: `tcp:${withPort}`,
    hwHostPort: withPort,
    isAuto: false,
    isLoopback,
  };
}

export function generateFlashJtagTcl(project: ProjectRecord): string {
  const projSafe = sanitizeId(project.name);
  const target = parseJtagTarget(project.jtagServer);
  return `# ==============================================================================
# ZYNQ Programmable Studio — Vitis XSCT JTAG Hardware Deployment Script
# Board: EBAZ4205 (xc7z010clg400-1) | OS: FreeRTOS
# Debug Probe: Xilinx hw_server (${target.xsctUrl})
# Usage: xsct flash_jtag.tcl
# ==============================================================================

set jtag_url "${target.xsctUrl}"
set is_loopback ${target.isLoopback ? 1 : 0}

if {$jtag_url eq "auto"} {
    if {[catch {connect -new -url tcp:127.0.0.1:3121 -x} _c]} { connect }
} elseif {[catch {connect -url $jtag_url} conn_err]} {
    if {$is_loopback} {
        puts "Note: $jtag_url not yet listening ($conn_err); auto-launching local hw_server (GDB port 3122 avoids Studio port 3000)..."
        if {[catch {exec hw_server -d -s tcp::3121 -e "set gdb-server-port 3122" -e "set auto-open-ports 0"}]} {
            catch {exec hw_server -d -s tcp::3121}
        }
        after 800
        if {[catch {connect -url $jtag_url}]} {
            connect
        }
    } else {
        error "Failed to connect to remote Xilinx hw_server at $jtag_url: $conn_err"
    }
}

puts "Detected JTAG Debug Targets:"
puts [targets]

# Verify artifact freshness before programming
set xsa_file "./build/${projSafe}.xsa"
set elf_file "./build/ebaz_freertos.elf"
if {[file exists $xsa_file] && [file exists $elf_file]} {
    if {[file mtime $elf_file] < [file mtime $xsa_file]} {
        puts "WARN: ebaz_freertos.elf is OLDER than ${projSafe}.xsa! Rebuild C/C++ SDK to match the latest PL hardware."
    }
}

# 1. Reset Zynq APU and Program PL Bitstream (${projSafe}.bit)
targets -set -nocase -filter {name =~ "*APU*"}
rst -system
after 500

puts "Programming PL Bitstream: ./build/${projSafe}.bit"
fpga -file ./build/${projSafe}.bit

# 2. Initialize Zynq-7010 PS DDR3, Clocks, MIO & PS-PL Level Shifters
set ps7_candidates [list \\
    "./vitis_ws/ebaz4205_hw/export/ebaz4205_hw/hw/ps7_init.tcl" \\
    "./vitis_ws/ebaz4205_hw/hw/ps7_init.tcl" \\
    "./build/ps7_init.tcl" \\
]
set ps7_tcl ""
foreach cand $ps7_candidates {
    if {[file exists $cand]} {
        set ps7_tcl $cand
        break
    }
}
if {$ps7_tcl eq ""} {
    set extra_ps7 [glob -nocomplain "./vitis_ws/*/hw/ps7_init.tcl" "./vitis_ws/*/export/*/hw/ps7_init.tcl"]
    if {[llength $extra_ps7] > 0} {
        set ps7_tcl [lindex $extra_ps7 0]
    }
}

set use_xsa_ps7 0
if {$ps7_tcl ne "" && [file exists $xsa_file]} {
    if {[file mtime $xsa_file] > [file mtime $ps7_tcl]} {
        puts "WARN: ${projSafe}.xsa is newer than cached $ps7_tcl — loading fresh ps7_init directly from XSA!"
        set use_xsa_ps7 1
    }
}

if {$ps7_tcl ne "" && !$use_xsa_ps7} {
    puts "Initializing PS7 using $ps7_tcl"
    targets -set -nocase -filter {name =~ "*APU*"}
    source $ps7_tcl
    ps7_init
    ps7_post_config
} elseif {[file exists $xsa_file]} {
    puts "Initializing PS7 directly from $xsa_file..."
    targets -set -nocase -filter {name =~ "*APU*"}
    loadhw -hw $xsa_file -mem-ranges [list {0x40000000 0xbfffffff}]
    ps7_init
    ps7_post_config
} else {
    disconnect
    error "Neither ps7_init.tcl nor $xsa_file was found. Run 'Build (C/C++ SDK)' or Vivado build first."
}

# 3. Reset Cortex-A9 Core 0, Download FreeRTOS ELF & Start Execution
if {[catch {targets -set -nocase -filter {name =~ "*ARM*Cortex-A9*#0"}}]} {
    targets -set -nocase -filter {name =~ "*ARM*#0"}
}
rst -processor
after 100
puts "Downloading FreeRTOS Firmware: ./build/ebaz_freertos.elf"
dow -force ./build/ebaz_freertos.elf
con
after 200
disconnect
puts "ZYNQ Programmable Studio: EBAZ4205 PL programmed and FreeRTOS running via Xilinx JTAG Probe."
`;
}

export function generateProgramPlJtagTcl(project: ProjectRecord): string {
  const projSafe = sanitizeId(project.name);
  const target = parseJtagTarget(project.jtagServer);
  return `# ==============================================================================
# ZYNQ Programmable Studio — Vivado Hardware Manager JTAG Bitstream Script
# Board: EBAZ4205 (xc7z010clg400-1) | Debug Probe: hw_server (${target.hwHostPort})
# Usage: vivado -mode batch -nojournal -nolog -source program_pl_jtag.tcl
# ==============================================================================

open_hw_manager
${
  target.isAuto
    ? `connect_hw_server -allow_non_jtag`
    : target.isLoopback
    ? `if {[catch {connect_hw_server -url ${target.hwHostPort} -allow_non_jtag} hw_err]} {
    puts "Note: ${target.hwHostPort} not yet listening ($hw_err); starting local hw_server..."
    connect_hw_server -allow_non_jtag
}`
    : `connect_hw_server -url ${target.hwHostPort} -allow_non_jtag`
}

set err_msg ""
if {[catch {
    set hw_targets [get_hw_targets]
    if {[llength $hw_targets] == 0} {
        error "No Xilinx JTAG Debug Probe hardware targets detected on ${target.hwHostPort}."
    }
    open_hw_target [lindex $hw_targets 0]

    set fpga_dev [lindex [get_hw_devices xc7z010*] 0]
    if {$fpga_dev eq ""} {
        set fpga_dev [lindex [get_hw_devices xc7z*] 0]
    }
    if {$fpga_dev eq ""} {
        foreach dev [get_hw_devices] {
            if {![string match -nocase "*arm_dap*" $dev]} {
                set fpga_dev $dev
                break
            }
        }
    }
    if {$fpga_dev eq ""} {
        error "No Zynq PL FPGA device (xc7z010) found on JTAG chain (only DAP or empty chain)."
    }

    current_hw_device $fpga_dev
    refresh_hw_device -update_hw_probes false $fpga_dev
    set_property PROBES.FILE {} $fpga_dev
    set_property FULL_PROBES.FILE {} $fpga_dev
    set_property PROGRAM.FILE {./build/${projSafe}.bit} $fpga_dev
    program_hw_devices $fpga_dev
    refresh_hw_device $fpga_dev
} err_msg]} {
    catch {close_hw_target}
    catch {disconnect_hw_server}
    catch {close_hw_manager}
    error $err_msg
}

catch {close_hw_target}
catch {disconnect_hw_server}
catch {close_hw_manager}
puts "ZYNQ Programmable Studio: PL Bitstream ./build/${projSafe}.bit programmed via Vivado JTAG."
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
          -I./src -I./src/drivers -I./bsp/ps7_cortexa9_0/include -DFREERTOS_ZYNQ7010
LDFLAGS = -mcpu=cortex-a9 -mfpu=neon -mfloat-abi=hard -Wl,-T -Wl,lscript.ld -lm

SRCS    = src/${projSafe}.c \$(wildcard src/drivers/*.c)
OBJS    = \$(patsubst %.c,build/%.o,\$(notdir \$(SRCS)))

all: \$(TARGET)

\$(TARGET): \$(SRCS)
\t@mkdir -p build
\t\$(CC) \$(CFLAGS) \$(SRCS) \$(LDFLAGS) -o \$@
\t\$(SIZE) \$@

bootbin: build/boot.bif
\tbootgen -arch zynq -image build/boot.bif -o build/BOOT.BIN -w

program-pl-jtag:
\tvivado -mode batch -nojournal -nolog -source program_pl_jtag.tcl

flash-jtag:
\txsct flash_jtag.tcl
`;
}

export function generateAllCode(
  project: ProjectRecord,
  nodes: SchematicNode[],
  edges: SchematicEdge[],
  pins: PinMapping[]
): CodegenBundle {
  const projSafe = sanitizeId(project.name);
  const { driverFiles, blockBundles } = generateDriverAndBundleCollection(project, nodes, pins);
  return {
    cFilename: `${projSafe}.c`,
    cCode: generateFreeRtosC(project, nodes, pins),
    vivadoTcl: generateVivadoTcl(project, nodes, edges, pins),
    xdc: generateXdc(pins, project, nodes),
    vitisTcl: generateVitisTcl(project, nodes),
    flashJtagTcl: generateFlashJtagTcl(project),
    programPlJtagTcl: generateProgramPlJtagTcl(project),
    makefile: generateMakefile(project),
    verilogFiles: generateProjectVerilogFiles(nodes),
    driverFiles,
    blockBundles,
  };
}
