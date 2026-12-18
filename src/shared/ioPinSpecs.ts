import type { HeaderGroup, PinMapping, SchematicNode } from './types';
import { EBAZ_HEADERS, EBAZ_LED_PINS } from './ebaz4205Pins';

export interface ExternalPinSlot {
  slotKey: string;
  label: string;
  direction: 'in' | 'out' | 'inout';
  defaultHeaderGroup: HeaderGroup;
  defaultPin: string;
  isClock?: boolean;
  fixedPin?: boolean;
}

export interface NodeExternalPinSpec {
  mode: 'pl_pins' | 'pl_optional_clock' | 'pl_variable_gpio' | 'ps_fixed_mio' | 'internal_only';
  hardwareSummary: string;
  slots: ExternalPinSlot[];
  minCount?: number;
  maxCount?: number;
}

const DATA1_PINS = EBAZ_HEADERS.find((h) => h.id === 'DATA1')!;
const DATA1_GPIO = [...DATA1_PINS.topRow, ...DATA1_PINS.bottomRow]
  .filter((p) => p.kind === 'gpio')
  .map((p) => p.pin); // 14 pins: F19,F20,H18,D20,H17,C20,B19,A20,K17,E19,D19,D18,B20,H16

const DATA2_PINS = EBAZ_HEADERS.find((h) => h.id === 'DATA2')!;
const DATA2_GPIO = [...DATA2_PINS.topRow, ...DATA2_PINS.bottomRow]
  .filter((p) => p.kind === 'gpio')
  .map((p) => p.pin); // 14 pins: M20,M18,L16,K19,K18,J19,G19,G20,L17,L20,L19,J20,H20,J18

const DATA3_PINS = EBAZ_HEADERS.find((h) => h.id === 'DATA3')!;
const DATA3_GPIO = [...DATA3_PINS.topRow, ...DATA3_PINS.bottomRow]
  .filter((p) => p.kind === 'gpio')
  .map((p) => p.pin); // 14 pins: V20,U20,P19,R18,P20,N17,P18,M19,U19,T19,T20,R19,M17,N20

const SPARE_HEADER_POOL: Array<{ pin: string; headerGroup: HeaderGroup }> = [
  ...DATA1_GPIO.map((pin) => ({ pin, headerGroup: 'DATA1' as HeaderGroup })),
  ...DATA2_GPIO.map((pin) => ({ pin, headerGroup: 'DATA2' as HeaderGroup })),
  ...DATA3_GPIO.map((pin) => ({ pin, headerGroup: 'DATA3' as HeaderGroup })),
  ...EBAZ_LED_PINS.map((l) => ({ pin: l.pin, headerGroup: 'LED' as HeaderGroup })),
];

const AD9226_SLOTS: ExternalPinSlot[] = [
  ...Array.from({ length: 12 }, (_, idx) => ({
    slotKey: `ADC_D${idx}`,
    label: idx === 0 ? 'ADC_D0 (LSB)' : idx === 11 ? 'ADC_D11 (MSB)' : `ADC_D${idx}`,
    direction: 'in' as const,
    defaultHeaderGroup: 'DATA1' as HeaderGroup,
    defaultPin: DATA1_GPIO[idx],
  })),
  {
    slotKey: 'ADC_CLK',
    label: 'ADC_CLK (Sample Clk Out)',
    direction: 'out',
    defaultHeaderGroup: 'DATA1',
    defaultPin: DATA1_GPIO[12], // B20
  },
  {
    slotKey: 'ADC_OTR',
    label: 'ADC_OTR (Out-of-Range)',
    direction: 'in',
    defaultHeaderGroup: 'DATA1',
    defaultPin: DATA1_GPIO[13], // H16
  },
];

const ADC_DUAL_DDR_SLOTS: ExternalPinSlot[] = [
  ...Array.from({ length: 14 }, (_, idx) => ({
    slotKey: `DDR_D${idx}`,
    label: `DDR_D${idx} (IDDR Bit ${idx})`,
    direction: 'in' as const,
    defaultHeaderGroup: 'DATA1' as HeaderGroup,
    defaultPin: DATA1_GPIO[idx],
  })),
  {
    slotKey: 'ADC_CLK',
    label: 'ADC_CLK (DDR Sample Clk)',
    direction: 'out',
    defaultHeaderGroup: 'DATA3',
    defaultPin: DATA3_GPIO[1], // U20
  },
];

const DAC_14BIT_SLOTS: ExternalPinSlot[] = [
  ...Array.from({ length: 14 }, (_, idx) => ({
    slotKey: `DAC_D${idx}`,
    label: idx === 0 ? 'DAC_D0 (LSB)' : idx === 13 ? 'DAC_D13 (MSB)' : `DAC_D${idx}`,
    direction: 'out' as const,
    defaultHeaderGroup: 'DATA2' as HeaderGroup,
    defaultPin: DATA2_GPIO[idx],
  })),
  {
    slotKey: 'DAC_CLK',
    label: 'DAC_CLK (DAC WRT/Clk Out)',
    direction: 'out',
    defaultHeaderGroup: 'DATA3',
    defaultPin: DATA3_GPIO[0], // V20
  },
];

const DVP_CAM_SLOTS: ExternalPinSlot[] = [
  ...Array.from({ length: 8 }, (_, idx) => ({
    slotKey: `CAM_D${idx}`,
    label: `CAM_D${idx} (Pixel Bit ${idx})`,
    direction: 'in' as const,
    defaultHeaderGroup: 'DATA1' as HeaderGroup,
    defaultPin: DATA1_GPIO[idx],
  })),
  {
    slotKey: 'CAM_PCLK',
    label: 'CAM_PCLK (Pixel Clk In)',
    direction: 'in',
    defaultHeaderGroup: 'DATA1',
    defaultPin: DATA1_GPIO[8], // K17
  },
  {
    slotKey: 'CAM_VSYNC',
    label: 'CAM_VSYNC (Frame Sync)',
    direction: 'in',
    defaultHeaderGroup: 'DATA1',
    defaultPin: DATA1_GPIO[9], // E19
  },
  {
    slotKey: 'CAM_HREF',
    label: 'CAM_HREF (Line Valid)',
    direction: 'in',
    defaultHeaderGroup: 'DATA1',
    defaultPin: DATA1_GPIO[10], // D19
  },
  {
    slotKey: 'CAM_XCLK',
    label: 'CAM_XCLK (25MHz MCLK Out)',
    direction: 'out',
    defaultHeaderGroup: 'DATA1',
    defaultPin: DATA1_GPIO[11], // D18
  },
];

const HDMI_TMDS_SLOTS: ExternalPinSlot[] = [
  { slotKey: 'TMDS_CLK_P', label: 'TMDS_CLK+', direction: 'out', defaultHeaderGroup: 'DATA3', defaultPin: 'V20' },
  { slotKey: 'TMDS_CLK_N', label: 'TMDS_CLK-', direction: 'out', defaultHeaderGroup: 'DATA3', defaultPin: 'U19' },
  { slotKey: 'TMDS_D0_P', label: 'TMDS_D0+ (Blue)', direction: 'out', defaultHeaderGroup: 'DATA3', defaultPin: 'U20' },
  { slotKey: 'TMDS_D0_N', label: 'TMDS_D0- (Blue)', direction: 'out', defaultHeaderGroup: 'DATA3', defaultPin: 'T19' },
  { slotKey: 'TMDS_D1_P', label: 'TMDS_D1+ (Green)', direction: 'out', defaultHeaderGroup: 'DATA3', defaultPin: 'P19' },
  { slotKey: 'TMDS_D1_N', label: 'TMDS_D1- (Green)', direction: 'out', defaultHeaderGroup: 'DATA3', defaultPin: 'T20' },
  { slotKey: 'TMDS_D2_P', label: 'TMDS_D2+ (Red)', direction: 'out', defaultHeaderGroup: 'DATA3', defaultPin: 'R18' },
  { slotKey: 'TMDS_D2_N', label: 'TMDS_D2- (Red)', direction: 'out', defaultHeaderGroup: 'DATA3', defaultPin: 'R19' },
];

const EMIO_GMII_SLOTS: ExternalPinSlot[] = [
  { slotKey: 'GMII_RX_CLK', label: 'PHY_RX_CLK (25MHz)', direction: 'in', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'U14', isClock: true, fixedPin: true },
  { slotKey: 'GMII_TX_CLK', label: 'PHY_TX_CLK (25MHz)', direction: 'in', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'U15', isClock: true, fixedPin: true },
  { slotKey: 'GMII_RX_DV', label: 'PHY_RX_DV', direction: 'in', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'W16', fixedPin: true },
  { slotKey: 'GMII_TX_EN', label: 'PHY_TX_EN', direction: 'out', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'W19', fixedPin: true },
  { slotKey: 'GMII_RXD0', label: 'PHY_RXD[0]', direction: 'in', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'Y16', fixedPin: true },
  { slotKey: 'GMII_RXD1', label: 'PHY_RXD[1]', direction: 'in', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'V16', fixedPin: true },
  { slotKey: 'GMII_RXD2', label: 'PHY_RXD[2]', direction: 'in', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'V17', fixedPin: true },
  { slotKey: 'GMII_RXD3', label: 'PHY_RXD[3]', direction: 'in', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'Y17', fixedPin: true },
  { slotKey: 'GMII_TXD0', label: 'PHY_TXD[0]', direction: 'out', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'W18', fixedPin: true },
  { slotKey: 'GMII_TXD1', label: 'PHY_TXD[1]', direction: 'out', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'Y18', fixedPin: true },
  { slotKey: 'GMII_TXD2', label: 'PHY_TXD[2]', direction: 'out', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'V18', fixedPin: true },
  { slotKey: 'GMII_TXD3', label: 'PHY_TXD[3]', direction: 'out', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'Y19', fixedPin: true },
  { slotKey: 'GMII_MDC', label: 'MDIO_MDC', direction: 'out', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'W15', fixedPin: true },
  { slotKey: 'GMII_MDIO', label: 'MDIO_DATA', direction: 'inout', defaultHeaderGroup: 'EMIO_ETH', defaultPin: 'Y14', fixedPin: true },
];

export const EXTERNAL_PIN_SPECS: Record<string, NodeExternalPinSpec> = {
  clock_gen: {
    mode: 'pl_pins',
    hardwareSummary: 'Onboard 50 MHz Crystal Oscillator (Fixed Package Pin N18)',
    slots: [
      {
        slotKey: 'PL_XTAL_50MHz',
        label: 'PL_XTAL_50MHz (50MHz Osc)',
        direction: 'in',
        defaultHeaderGroup: 'PL_XTAL',
        defaultPin: 'N18',
        isClock: true,
        fixedPin: true,
      },
    ],
  },
  clock_wiz: {
    mode: 'pl_optional_clock',
    hardwareSummary: 'MMCME2 Clock Synthesizer (uses N18 only if no PL_XTAL_50MHz block exists; otherwise clocked from PS FCLK/BUFG)',
    slots: [
      {
        slotKey: 'PL_XTAL_50MHz',
        label: 'CLK_IN1 (50MHz XTAL)',
        direction: 'in',
        defaultHeaderGroup: 'PL_XTAL',
        defaultPin: 'N18',
        isClock: true,
        fixedPin: true,
      },
    ],
  },
  adc_capture: {
    mode: 'pl_pins',
    hardwareSummary: '12-bit Parallel CMOS ADC (e.g. AD9226) — 12x Data + ADC_CLK + OTR (14 pins, fits DATA1 header)',
    slots: AD9226_SLOTS,
  },
  adc_dual_ddr: {
    mode: 'pl_pins',
    hardwareSummary: '14-bit Dual-Edge IDDR ADC Bus + Sample Clock Output (15 PL pins)',
    slots: ADC_DUAL_DDR_SLOTS,
  },
  dac_tx_lvds: {
    mode: 'pl_pins',
    hardwareSummary: '14-bit High-Speed ODDR Parallel DAC (e.g. AD9767) + DAC_CLK Output (15 PL pins)',
    slots: DAC_14BIT_SLOTS,
  },
  pdm_mic: {
    mode: 'pl_pins',
    hardwareSummary: 'PDM MEMS Microphone (e.g. MP34DT01) — PDM_CLK Out (~3.125MHz) + PDM_DATA In (2 PL pins)',
    slots: [
      { slotKey: 'PDM_CLK', label: 'PDM_CLK (Mic Clock Out)', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'J19' },
      { slotKey: 'PDM_DATA', label: 'PDM_DATA (1-bit Bitstream)', direction: 'in', defaultHeaderGroup: 'DATA2', defaultPin: 'K19' },
    ],
  },
  i2s_rx: {
    mode: 'pl_pins',
    hardwareSummary: 'I2S Master Receiver (e.g. INMP441 / PCM1808) — SDATA + LRCLK + SCLK (3 PL pins)',
    slots: [
      { slotKey: 'I2S_SDATA', label: 'I2S_SDATA (Serial Data In)', direction: 'in', defaultHeaderGroup: 'DATA2', defaultPin: 'M20' },
      { slotKey: 'I2S_LRCLK', label: 'I2S_LRCLK / WS (Word Sel Out)', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'L16' },
      { slotKey: 'I2S_SCLK', label: 'I2S_SCLK / BCLK (Bit Clk Out)', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'K19' },
    ],
  },
  i2s_tx: {
    mode: 'pl_pins',
    hardwareSummary: 'I2S Master Transmitter (e.g. PCM5102 / CS4344) — SDATA + LRCLK + SCLK (3 PL pins)',
    slots: [
      { slotKey: 'I2S_SDATA', label: 'I2S_SDATA (Serial Data Out)', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'M18' },
      { slotKey: 'I2S_LRCLK', label: 'I2S_LRCLK / WS (Word Sel Out)', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'L19' },
      { slotKey: 'I2S_SCLK', label: 'I2S_SCLK / BCLK (Bit Clk Out)', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'L20' },
    ],
  },
  tdm_audio: {
    mode: 'pl_pins',
    hardwareSummary: '8-Channel Serial TDM Audio Bus — TDM_SDATA + TDM_BCLK + TDM_FSYNC (3 PL pins)',
    slots: [
      { slotKey: 'TDM_SDATA', label: 'TDM_SDATA (Serial In)', direction: 'in', defaultHeaderGroup: 'DATA2', defaultPin: 'G19' },
      { slotKey: 'TDM_BCLK', label: 'TDM_BCLK (Bit Clk Out)', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'L16' },
      { slotKey: 'TDM_FSYNC', label: 'TDM_FSYNC (Frame Sync Out)', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'L17' },
    ],
  },
  dvp_cam: {
    mode: 'pl_pins',
    hardwareSummary: 'OV7670 / OV5640 8-bit DVP Camera — D[7:0] + PCLK + VSYNC + HREF + XCLK (12 PL pins)',
    slots: DVP_CAM_SLOTS,
  },
  hdmi_tx: {
    mode: 'pl_pins',
    hardwareSummary: '720p DVI/HDMI TMDS Differential Output — CLK± & D0±..D2± (8 PL pins on DATA3)',
    slots: HDMI_TMDS_SLOTS,
  },
  axi_iic: {
    mode: 'pl_pins',
    hardwareSummary: 'AXI I2C Master Bus — SCL + SDA Bidirectional Open-Drain (2 PL pins)',
    slots: [
      { slotKey: 'IIC_SCL', label: 'IIC_SCL (Clock)', direction: 'inout', defaultHeaderGroup: 'DATA1', defaultPin: 'C20' },
      { slotKey: 'IIC_SDA', label: 'IIC_SDA (Data)', direction: 'inout', defaultHeaderGroup: 'DATA1', defaultPin: 'B20' },
    ],
  },
  axi_qspi: {
    mode: 'pl_pins',
    hardwareSummary: 'AXI Quad-SPI Master — SCK + MOSI (IO0) + MISO (IO1) + SS0 (4 PL pins)',
    slots: [
      { slotKey: 'SPI_SCK', label: 'SPI_SCK (Clock)', direction: 'inout', defaultHeaderGroup: 'DATA1', defaultPin: 'B19' },
      { slotKey: 'SPI_MOSI', label: 'SPI_MOSI / IO0', direction: 'inout', defaultHeaderGroup: 'DATA1', defaultPin: 'A20' },
      { slotKey: 'SPI_MISO', label: 'SPI_MISO / IO1', direction: 'inout', defaultHeaderGroup: 'DATA1', defaultPin: 'D19' },
      { slotKey: 'SPI_SS0', label: 'SPI_SS[0] (Chip Sel)', direction: 'inout', defaultHeaderGroup: 'DATA1', defaultPin: 'D18' },
    ],
  },
  axi_uartlite: {
    mode: 'pl_pins',
    hardwareSummary: 'AXI UARTLite Serial Port — RXD + TXD (2 PL pins)',
    slots: [
      { slotKey: 'UART_RXD', label: 'UART_RXD (Serial In)', direction: 'in', defaultHeaderGroup: 'DATA3', defaultPin: 'V20' },
      { slotKey: 'UART_TXD', label: 'UART_TXD (Serial Out)', direction: 'out', defaultHeaderGroup: 'DATA3', defaultPin: 'U20' },
    ],
  },
  axi_pwm: {
    mode: 'pl_pins',
    hardwareSummary: '6-Channel Hardware PWM Timer — PWM_CH0..CH5 (6 PL output pins)',
    slots: [
      { slotKey: 'PWM_CH0', label: 'PWM_CH0', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'L16' },
      { slotKey: 'PWM_CH1', label: 'PWM_CH1', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'K19' },
      { slotKey: 'PWM_CH2', label: 'PWM_CH2', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'K18' },
      { slotKey: 'PWM_CH3', label: 'PWM_CH3', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'J19' },
      { slotKey: 'PWM_CH4', label: 'PWM_CH4', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'G19' },
      { slotKey: 'PWM_CH5', label: 'PWM_CH5', direction: 'out', defaultHeaderGroup: 'DATA2', defaultPin: 'G20' },
    ],
  },
  gpio_pin: {
    mode: 'pl_variable_gpio',
    hardwareSummary: 'Configurable 1..8-bit AXI GPIO Port (LEDs or Expansion Headers)',
    minCount: 1,
    maxCount: 8,
    slots: [
      { slotKey: 'GPIO_0', label: 'GPIO[0]', direction: 'out', defaultHeaderGroup: 'LED', defaultPin: 'W13' },
      { slotKey: 'GPIO_1', label: 'GPIO[1]', direction: 'out', defaultHeaderGroup: 'LED', defaultPin: 'W14' },
      { slotKey: 'GPIO_2', label: 'GPIO[2]', direction: 'inout', defaultHeaderGroup: 'DATA2', defaultPin: 'M20' },
      { slotKey: 'GPIO_3', label: 'GPIO[3]', direction: 'inout', defaultHeaderGroup: 'DATA2', defaultPin: 'M18' },
      { slotKey: 'GPIO_4', label: 'GPIO[4]', direction: 'inout', defaultHeaderGroup: 'DATA2', defaultPin: 'L16' },
      { slotKey: 'GPIO_5', label: 'GPIO[5]', direction: 'inout', defaultHeaderGroup: 'DATA2', defaultPin: 'K19' },
      { slotKey: 'GPIO_6', label: 'GPIO[6]', direction: 'inout', defaultHeaderGroup: 'DATA1', defaultPin: 'A20' },
      { slotKey: 'GPIO_7', label: 'GPIO[7]', direction: 'inout', defaultHeaderGroup: 'DATA1', defaultPin: 'H16' },
    ],
  },
  emio_gmii: {
    mode: 'pl_pins',
    hardwareSummary: 'Onboard IP101GA 10/100M Ethernet PHY via Zynq ENET0 EMIO (14 Fixed PCB Pins)',
    slots: EMIO_GMII_SLOTS,
  },
  ps_mio_i2c: {
    mode: 'ps_fixed_mio',
    hardwareSummary: 'Fixed PS7 MIO26 (SCL) / MIO27 (SDA) — Routed inside Zynq PS, no PL XDC pins required',
    slots: [
      { slotKey: 'PS_I2C0_SCL', label: 'I2C0_SCL', direction: 'inout', defaultHeaderGroup: 'DATA1', defaultPin: 'MIO26', fixedPin: true },
      { slotKey: 'PS_I2C0_SDA', label: 'I2C0_SDA', direction: 'inout', defaultHeaderGroup: 'DATA1', defaultPin: 'MIO27', fixedPin: true },
    ],
  },
  ps_sd_fatfs: {
    mode: 'ps_fixed_mio',
    hardwareSummary: 'Fixed PS7 SDIO0 Onboard MicroSD Slot (MIO40..45, CD MIO34) — No PL XDC pins required',
    slots: [
      { slotKey: 'SD_CLK', label: 'SDIO0_CLK', direction: 'out', defaultHeaderGroup: 'SD', defaultPin: 'MIO40', fixedPin: true },
      { slotKey: 'SD_CMD', label: 'SDIO0_CMD', direction: 'inout', defaultHeaderGroup: 'SD', defaultPin: 'MIO41', fixedPin: true },
      { slotKey: 'SD_D0', label: 'SDIO0_DAT0', direction: 'inout', defaultHeaderGroup: 'SD', defaultPin: 'MIO42', fixedPin: true },
      { slotKey: 'SD_D1', label: 'SDIO0_DAT1', direction: 'inout', defaultHeaderGroup: 'SD', defaultPin: 'MIO43', fixedPin: true },
      { slotKey: 'SD_D2', label: 'SDIO0_DAT2', direction: 'inout', defaultHeaderGroup: 'SD', defaultPin: 'MIO44', fixedPin: true },
      { slotKey: 'SD_D3', label: 'SDIO0_DAT3', direction: 'inout', defaultHeaderGroup: 'SD', defaultPin: 'MIO45', fixedPin: true },
      { slotKey: 'SD_CD', label: 'SDIO0_CD', direction: 'in', defaultHeaderGroup: 'SD', defaultPin: 'MIO34', fixedPin: true },
    ],
  },
};

export function getExternalPinSpec(nodeType: string): NodeExternalPinSpec {
  return (
    EXTERNAL_PIN_SPECS[nodeType] || {
      mode: 'internal_only',
      hardwareSummary: 'Internal PL AXI / Stream or PS Software Module — No external FPGA package pins required',
      slots: [],
    }
  );
}

export function hasConfigurableExternalPins(nodeType: string): boolean {
  const spec = getExternalPinSpec(nodeType);
  return spec.mode !== 'internal_only';
}

export function findPinForSlot(
  nodePins: PinMapping[],
  slotKey: string,
  fallbackIndex?: number
): PinMapping | undefined {
  const upperSlot = slotKey.toUpperCase();
  const exact = nodePins.find((p) => p.signalName.toUpperCase() === upperSlot);
  if (exact) return exact;

  const suffix = nodePins.find((p) => {
    const s = p.signalName.toUpperCase();
    return s.endsWith(`_${upperSlot}`) || s.startsWith(`${upperSlot} `) || s.includes(`(${upperSlot})`);
  });
  if (suffix) return suffix;

  if (fallbackIndex !== undefined && fallbackIndex >= 0 && fallbackIndex < nodePins.length) {
    return nodePins[fallbackIndex];
  }
  return undefined;
}

const RESERVED_SPECIAL_PINS = new Set([
  'N18', 'U14', 'U15', 'W16', 'W19', 'Y16', 'V16', 'V17', 'Y17',
  'W18', 'Y18', 'V18', 'Y19', 'W15', 'Y14', 'U18',
]);

export function buildDefaultPinsForNode(
  node: SchematicNode,
  existingPins: PinMapping[],
  projectId: number,
  allNodes: SchematicNode[] = []
): PinMapping[] {
  const spec = getExternalPinSpec(node.type);
  if (spec.mode === 'internal_only') return [];

  if (spec.mode === 'pl_optional_clock') {
    const hasDedicatedXtal =
      allNodes.some((n) => n.id !== node.id && n.type === 'clock_gen') ||
      existingPins.some((p) => p.ebazPin.toUpperCase() === 'N18');
    if (hasDedicatedXtal) return [];
  }

  const usedPins = new Set(existingPins.map((p) => p.ebazPin.toUpperCase()));
  const slotsToCreate =
    spec.mode === 'pl_variable_gpio' ? spec.slots.slice(0, 2) : spec.slots;

  const created: PinMapping[] = [];
  for (const slot of slotsToCreate) {
    const defUpper = slot.defaultPin.toUpperCase();
    let chosenPin = slot.defaultPin;
    let chosenGroup = slot.defaultHeaderGroup;

    if (!slot.fixedPin && !/^MIO/i.test(defUpper)) {
      if (usedPins.has(defUpper) || RESERVED_SPECIAL_PINS.has(defUpper)) {
        const spare = SPARE_HEADER_POOL.find(
          (cand) => !usedPins.has(cand.pin.toUpperCase()) && !RESERVED_SPECIAL_PINS.has(cand.pin.toUpperCase())
        );
        if (spare) {
          chosenPin = spare.pin;
          chosenGroup = spare.headerGroup;
        }
      }
      usedPins.add(chosenPin.toUpperCase());
    }

    created.push({
      projectId,
      nodeId: node.id,
      signalName: slot.slotKey,
      ebazPin: chosenPin,
      headerGroup: chosenGroup,
      ioStandard: 'LVCMOS33',
      direction: slot.direction,
    });
  }

  return created;
}

export function pickHeaderGroupPins(
  headerId: 'DATA1' | 'DATA2' | 'DATA3',
  slots: ExternalPinSlot[],
  otherUsedPins: Set<string>
): Array<{ slot: ExternalPinSlot; pin: string; headerGroup: HeaderGroup }> {
  const hdr = EBAZ_HEADERS.find((h) => h.id === headerId);
  if (!hdr) return [];
  const headerPool = [...hdr.topRow, ...hdr.bottomRow]
    .filter((p) => p.kind === 'gpio')
    .map((p) => ({ pin: p.pin, headerGroup: headerId as HeaderGroup }));

  const fallbackPool = [
    ...headerPool,
    ...SPARE_HEADER_POOL.filter((s) => s.headerGroup !== headerId),
  ];

  const taken = new Set(Array.from(otherUsedPins, (p) => p.toUpperCase()));
  RESERVED_SPECIAL_PINS.forEach((p) => taken.add(p));

  const out: Array<{ slot: ExternalPinSlot; pin: string; headerGroup: HeaderGroup }> = [];
  for (const slot of slots) {
    if (slot.fixedPin) {
      out.push({ slot, pin: slot.defaultPin, headerGroup: slot.defaultHeaderGroup });
      continue;
    }
    const cand = fallbackPool.find((c) => !taken.has(c.pin.toUpperCase()));
    if (cand) {
      taken.add(cand.pin.toUpperCase());
      out.push({ slot, pin: cand.pin, headerGroup: cand.headerGroup });
    } else {
      out.push({ slot, pin: slot.defaultPin, headerGroup: slot.defaultHeaderGroup });
    }
  }
  return out;
}
