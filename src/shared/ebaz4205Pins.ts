import type { HeaderGroup } from './types';

export interface EbazPinOption {
  pin: string;
  headerGroup: HeaderGroup;
  label: string;
  defaultIoStandard: string;
}

export interface EbazHeaderPinCell {
  pin: string;
  kind: 'gpio' | 'gnd' | 'nc' | 'pwr';
  diffTop?: string;
  diffBottom?: string;
}

export interface EbazHeaderDefinition {
  id: 'DATA1' | 'DATA2' | 'DATA3';
  name: string;
  topRow: EbazHeaderPinCell[];
  bottomRow: EbazHeaderPinCell[];
}

export const EBAZ_HEADERS: EbazHeaderDefinition[] = [
  {
    id: 'DATA3',
    name: 'DATA3',
    topRow: [
      { pin: 'V20', kind: 'gpio', diffTop: 'L16P' },
      { pin: 'U20', kind: 'gpio', diffTop: 'L15N' },
      { pin: 'P19', kind: 'gpio', diffTop: 'L13N' },
      { pin: 'R18', kind: 'gpio', diffTop: 'L23N' },
      { pin: 'P20', kind: 'gpio', diffTop: 'L14N' },
      { pin: 'N17', kind: 'gpio', diffTop: 'L23N' },
      { pin: 'P18', kind: 'gpio', diffTop: 'L20N' },
      { pin: 'M19', kind: 'gpio', diffTop: 'L7P' },
      { pin: 'GND', kind: 'gnd' },
      { pin: '12V', kind: 'pwr' },
    ],
    bottomRow: [
      { pin: 'U19', kind: 'gpio', diffBottom: 'L12N' },
      { pin: 'T19', kind: 'gpio', diffBottom: '-' },
      { pin: 'T20', kind: 'gpio', diffBottom: 'L15P' },
      { pin: 'R19', kind: 'gpio', diffBottom: '-' },
      { pin: 'GND', kind: 'gnd' },
      { pin: 'NC', kind: 'nc' },
      { pin: 'M17', kind: 'gpio', diffBottom: 'L8P' },
      { pin: 'N20', kind: 'gpio', diffBottom: 'L14P' },
      { pin: 'GND', kind: 'gnd' },
      { pin: '12V', kind: 'pwr' },
    ],
  },
  {
    id: 'DATA2',
    name: 'DATA2',
    topRow: [
      { pin: 'M20', kind: 'gpio', diffTop: 'L7N' },
      { pin: 'M18', kind: 'gpio', diffTop: 'L8N' },
      { pin: 'L16', kind: 'gpio', diffTop: 'L11P' },
      { pin: 'K19', kind: 'gpio', diffTop: 'L10P' },
      { pin: 'K18', kind: 'gpio', diffTop: 'L12N' },
      { pin: 'J19', kind: 'gpio', diffTop: 'L10N' },
      { pin: 'G19', kind: 'gpio', diffTop: 'L18P' },
      { pin: 'G20', kind: 'gpio', diffTop: 'L18N' },
      { pin: 'GND', kind: 'gnd' },
      { pin: '12V', kind: 'pwr' },
    ],
    bottomRow: [
      { pin: 'L17', kind: 'gpio', diffBottom: 'L11N' },
      { pin: 'L20', kind: 'gpio', diffBottom: 'L9N' },
      { pin: 'L19', kind: 'gpio', diffBottom: 'L9P' },
      { pin: 'J20', kind: 'gpio', diffBottom: 'L17P' },
      { pin: 'GND', kind: 'gnd' },
      { pin: 'NC', kind: 'nc' },
      { pin: 'H20', kind: 'gpio', diffBottom: 'L17N' },
      { pin: 'J18', kind: 'gpio', diffBottom: 'L14P' },
      { pin: 'GND', kind: 'gnd' },
      { pin: '12V', kind: 'pwr' },
    ],
  },
  {
    id: 'DATA1',
    name: 'DATA1',
    topRow: [
      { pin: 'F19', kind: 'gpio', diffTop: 'L15P' },
      { pin: 'F20', kind: 'gpio', diffTop: 'L15N' },
      { pin: 'H18', kind: 'gpio', diffTop: 'L14N' },
      { pin: 'D20', kind: 'gpio', diffTop: 'L4N' },
      { pin: 'H17', kind: 'gpio', diffTop: 'L13N' },
      { pin: 'C20', kind: 'gpio', diffTop: 'L1P' },
      { pin: 'B19', kind: 'gpio', diffTop: 'L2P' },
      { pin: 'A20', kind: 'gpio', diffTop: 'L2N' },
      { pin: 'GND', kind: 'gnd' },
      { pin: '12V', kind: 'pwr' },
    ],
    bottomRow: [
      { pin: 'K17', kind: 'gpio', diffBottom: 'L12P' },
      { pin: 'E19', kind: 'gpio', diffBottom: 'L5N' },
      { pin: 'D19', kind: 'gpio', diffBottom: 'L4P' },
      { pin: 'D18', kind: 'gpio', diffBottom: 'L3N' },
      { pin: 'GND', kind: 'gnd' },
      { pin: 'NC', kind: 'nc' },
      { pin: 'B20', kind: 'gpio', diffBottom: 'L1N' },
      { pin: 'H16', kind: 'gpio', diffBottom: 'L13P' },
      { pin: 'GND', kind: 'gnd' },
      { pin: '12V', kind: 'pwr' },
    ],
  },
];

export const EBAZ_ETHERNET_EMIO_PINS = [
  { signal: 'RX D3', pin: 'Y17' },
  { signal: 'RX D0', pin: 'Y16' },
  { signal: 'RESET ON/MDIO', pin: 'Y14' },
  { signal: 'MDC', pin: 'W15' },
  { signal: 'TX CLK', pin: 'U15' },
  { signal: 'RX CLK', pin: 'U14' },
  { signal: 'PHY CLK', pin: 'U18' },
  { signal: 'TX D3', pin: 'Y19' },
  { signal: 'TX D1', pin: 'Y18' },
  { signal: 'RX DV', pin: 'W16' },
  { signal: 'RX D1', pin: 'V16' },
  { signal: 'TX D2', pin: 'V18' },
  { signal: 'RX D2', pin: 'V17' },
  { signal: 'TX EN', pin: 'W19' },
  { signal: 'TX D0', pin: 'W18' },
];

export const EBAZ_SD_CARD_PINS = [
  { signal: 'DAT2', pin: 'MIO44' },
  { signal: 'DAT3/CD', pin: 'MIO45' },
  { signal: 'CMD', pin: 'MIO41' },
  { signal: 'CLK', pin: 'MIO40' },
  { signal: 'DAT0', pin: 'MIO42' },
  { signal: 'DAT1', pin: 'MIO43' },
  { signal: 'DETECT', pin: 'MIO34' },
];

export const EBAZ_FAN_PINS = [
  { signal: 'SPEED (J5)', pin: 'V15' },
  { signal: 'SPEED (J3)', pin: 'V13' },
  { signal: 'PWM (J5)', pin: 'V12' },
  { signal: 'PWM (J3)', pin: 'U12' },
];

export const EBAZ_LED_PINS = [
  { signal: 'LED_Green', pin: 'W13', color: 'Green' },
  { signal: 'LED_Red', pin: 'W14', color: 'Red' },
];

export const EBAZ_XTAL_PIN = {
  signal: 'PL_XTAL_50MHz',
  pin: 'N18',
  freqMhz: 50,
};

export const ALL_ASSIGNABLE_EBAZ_PINS: EbazPinOption[] = [
  {
    pin: 'N18',
    headerGroup: 'PL_XTAL',
    label: 'N18 — PL_XTAL_50MHz (50MHz Oscillator)',
    defaultIoStandard: 'LVCMOS33',
  },
  {
    pin: 'W13',
    headerGroup: 'LED',
    label: 'W13 — Onboard LED Green',
    defaultIoStandard: 'LVCMOS33',
  },
  {
    pin: 'W14',
    headerGroup: 'LED',
    label: 'W14 — Onboard LED Red',
    defaultIoStandard: 'LVCMOS33',
  },
  ...EBAZ_HEADERS.flatMap((hdr) =>
    [...hdr.topRow, ...hdr.bottomRow]
      .filter((p) => p.kind === 'gpio')
      .map((p) => ({
        pin: p.pin,
        headerGroup: hdr.id as HeaderGroup,
        label: `${p.pin} — ${hdr.id} Header (${p.diffTop || p.diffBottom || ''})`,
        defaultIoStandard: p.pin === 'F19' || p.pin === 'F20' ? 'LVDS_25' : 'LVCMOS33',
      }))
  ),
  ...EBAZ_ETHERNET_EMIO_PINS.map((p) => ({
    pin: p.pin,
    headerGroup: 'EMIO_ETH' as HeaderGroup,
    label: `${p.pin} — ${p.signal} (EMIO ETH)`,
    defaultIoStandard: 'LVCMOS33',
  })),
  ...EBAZ_FAN_PINS.map((p) => ({
    pin: p.pin,
    headerGroup: 'DATA3' as HeaderGroup,
    label: `${p.pin} — FAN ${p.signal}`,
    defaultIoStandard: 'LVCMOS33',
  })),
  ...EBAZ_SD_CARD_PINS.map((p) => ({
    pin: p.pin,
    headerGroup: 'SD' as HeaderGroup,
    label: `${p.pin} — SD ${p.signal}`,
    defaultIoStandard: 'LVCMOS33',
  })),
];
