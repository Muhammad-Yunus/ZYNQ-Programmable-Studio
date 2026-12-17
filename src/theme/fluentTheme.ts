import { createLightTheme, type BrandVariants, type Theme } from '@fluentui/react-components';

const zynqBrand: BrandVariants = {
  10: '#041226',
  20: '#0A2140',
  30: '#10315E',
  40: '#15427E',
  50: '#1B54A0',
  60: '#2166C2',
  70: '#2563EB',
  80: '#3B82F6',
  90: '#60A5FA',
  100: '#93C5FD',
  110: '#BFDBFE',
  120: '#DBEAFE',
  130: '#EFF6FF',
  140: '#F5F9FF',
  150: '#F8FBFF',
  160: '#FFFFFF',
};

export const zynqLightTheme: Theme = {
  ...createLightTheme(zynqBrand),
  fontFamilyBase: '"Plus Jakarta Sans", "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif',
  fontFamilyMonospace: '"JetBrains Mono", "Cascadia Code", ui-monospace, monospace',
  colorNeutralBackground1: '#FFFFFF',
  colorNeutralBackground2: '#F8F9FB',
  colorNeutralBackground3: '#F1F5F9',
  colorNeutralStroke1: '#E2E8F0',
  colorNeutralStroke2: '#CBD5E1',
  colorNeutralForeground1: '#0F172A',
  colorNeutralForeground2: '#334155',
  colorNeutralForeground3: '#64748B',
};
