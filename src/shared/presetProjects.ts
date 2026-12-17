import { getBlockLibraryItem } from './blockTemplates';
import type { HeaderGroup, ProjectStatus, SchematicEdge, SchematicNode } from './types';

export interface PresetPinDef {
  nodeId: string;
  signalName: string;
  ebazPin: string;
  headerGroup: HeaderGroup;
  ioStandard: string;
  direction: 'in' | 'out' | 'inout';
}

export interface PresetProjectSpec {
  key: string;
  name: string;
  title: string;
  description: string;
  status: ProjectStatus;
  clockFreqMhz: number;
  sshHost: string;
  uartPort: string;
  nodes: SchematicNode[];
  edges: SchematicEdge[];
  pins: PresetPinDef[];
}

function makeNode(
  id: string,
  type: string,
  x: number,
  y: number,
  overrides?: {
    label?: string;
    instanceName?: string;
    subtitle?: string;
    config?: SchematicNode['config'];
  }
): SchematicNode {
  const tpl = getBlockLibraryItem(type);
  if (!tpl) {
    throw new Error(`Unknown block template type: ${type}`);
  }
  return {
    id,
    type: tpl.type,
    domain: tpl.domain,
    vlnv: tpl.vlnv,
    instanceName: overrides?.instanceName ?? tpl.defaultLabel.replace(/[^A-Za-z0-9]/g, '_') + '_1',
    label: overrides?.label ?? tpl.defaultLabel,
    subtitle: overrides?.subtitle ?? tpl.defaultSubtitle,
    category: tpl.category,
    headerTone: tpl.headerTone,
    x,
    y,
    config: { ...tpl.defaultConfig, ...(overrides?.config ?? {}) },
    pins: tpl.defaultPins.map((p) => ({ ...p })),
  };
}

function edge(
  id: string,
  source: string,
  sourceHandle: string,
  target: string,
  targetHandle: string,
  signalType: SchematicEdge['signalType'],
  label?: string
): SchematicEdge {
  return { id, source, sourceHandle, target, targetHandle, signalType, label };
}

export const PRESET_PROJECTS: PresetProjectSpec[] = [
  // 1. adc_fft_accel (Canonical Reference Design)
  {
    key: 'adc_fft',
    name: 'adc_fft_accel',
    title: '01. ADC + FIR + AXI DMA + NEON FFT',
    description:
      '125 MSPS LVDS ADC capture with 128-tap PL FIR filter, Scatter-Gather AXI DMA, and 4096-pt ARM NEON Complex FFT under FreeRTOS.',
    status: 'deployed',
    clockFreqMhz: 50,
    sshHost: '192.168.1.100',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('pl_xtal_50mhz', 'clock_gen', 48, 48, { instanceName: 'Clock_1' }),
      makeNode('adc_capture_ip', 'adc_capture', 48, 224, { instanceName: 'ADC_Capture_1' }),
      makeNode('axi_stream_fifo', 'fifo_buffer', 48, 384, { instanceName: 'FIFO_1' }),
      makeNode('axi_dma_0', 'dma_controller', 320, 48, { instanceName: 'AXI_DMA_1' }),
      makeNode('fir_filter_accel', 'fir_filter', 320, 224, { instanceName: 'FIR_Filter_1' }),
      makeNode('freertos_dma_buf', 'memory_cma', 592, 48, { instanceName: 'udmabuf_cma 256MB' }),
      makeNode('ps_fft_neon', 'fft_dsp', 592, 224, { instanceName: 'FFT_Accel_1' }),
      makeNode('telemetry_sink', 'telemetry_sink', 592, 384, {
        instanceName: 'UART_Sink_1',
        config: { interfaceMode: 'UART + ETH', pinAssignment: 'W13', ioStandard: 'LVCMOS33', clockFreqMhz: 100 },
      }),
    ],
    edges: [
      edge('e1', 'pl_xtal_50mhz', 'clk0', 'adc_capture_ip', 'clk', 'clock'),
      edge('e2', 'pl_xtal_50mhz', 'clk0', 'fir_filter_accel', 'clk', 'clock'),
      edge('e3', 'adc_capture_ip', 'm_axis', 'fir_filter_accel', 'din', 'axi_stream'),
      edge('e4', 'adc_capture_ip', 'm_axis', 'axi_stream_fifo', 's_axis', 'axi_stream'),
      edge('e5', 'axi_stream_fifo', 'm_axis', 'axi_dma_0', 's_axis_s2mm', 'axi_stream'),
      edge('e6', 'fir_filter_accel', 'dout', 'axi_dma_0', 's_axis_s2mm', 'axi_mm'),
      edge('e7', 'axi_dma_0', 'm_axi_s2mm', 'freertos_dma_buf', 's_axi_hp0', 'axi_mm'),
      edge('e8', 'freertos_dma_buf', 'dma_out', 'ps_fft_neon', 'in_data', 'axi_mm'),
      edge('e9', 'axi_dma_0', 's2mm_introut', 'ps_fft_neon', 'irq_in', 'irq', 'IRQ_F2P[0]'),
      edge('e10', 'ps_fft_neon', 'out_mag', 'telemetry_sink', 'in_stream', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'pl_xtal_50mhz', signalName: 'PL_XTAL_50MHz (Clock)', ebazPin: 'N18', headerGroup: 'PL_XTAL', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'adc_capture_ip', signalName: 'DATA1_LVDS_P (ADC In)', ebazPin: 'F19', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'adc_capture_ip', signalName: 'DATA1_LVDS_N (ADC In)', ebazPin: 'F20', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'telemetry_sink', signalName: 'LED_Green (Status)', ebazPin: 'W13', headerGroup: 'LED', ioStandard: 'LVCMOS33', direction: 'out' },
    ],
  },

  // 2. motor_pwm_pid
  {
    key: 'motor_pwm_pid',
    name: 'motor_pwm_pid',
    title: '02. 3-Phase PWM & FreeRTOS PID Control',
    description:
      '6-channel complementary PL PWM timer driven by PS FreeRTOS 20kHz PID loop and PS7 FCLK_CLK0 on DATA2.',
    status: 'bitstream_ready',
    clockFreqMhz: 50,
    sshHost: '192.168.1.101',
    uartPort: '/dev/ttyUSB1',
    nodes: [
      makeNode('m_fclk', 'ps_fclk', 48, 96),
      makeNode('m_clk', 'clock_gen', 48, 240),
      makeNode('m_gpio', 'gpio_pin', 256, 240, { label: 'QDEC_GPIO_In', subtitle: 'DATA2 [M20/M18]' }),
      makeNode('m_pid', 'ps_pid_ctrl', 464, 96),
      makeNode('m_pwm', 'axi_pwm', 464, 240),
      makeNode('m_sink', 'telemetry_sink', 672, 160),
    ],
    edges: [
      edge('me1', 'm_fclk', 'fclk0', 'm_pid', 'fb_in', 'clock'),
      edge('me2', 'm_clk', 'clk0', 'm_gpio', 's_axi', 'clock'),
      edge('me3', 'm_gpio', 'gpio_io', 'm_pid', 'fb_in', 'axi_mm'),
      edge('me4', 'm_pid', 'cmd_out', 'm_pwm', 'duty_in', 'control'),
      edge('me5', 'm_pid', 'cmd_out', 'm_sink', 'in_stream', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'm_clk', signalName: 'PL_XTAL_50MHz', ebazPin: 'N18', headerGroup: 'PL_XTAL', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'm_gpio', signalName: 'QDEC_PhaseA', ebazPin: 'M20', headerGroup: 'DATA2', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'm_gpio', signalName: 'QDEC_PhaseB', ebazPin: 'M18', headerGroup: 'DATA2', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'm_pwm', signalName: 'PWM_CH0_H', ebazPin: 'L16', headerGroup: 'DATA2', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'm_pwm', signalName: 'PWM_CH1_L', ebazPin: 'K19', headerGroup: 'DATA2', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'm_pwm', signalName: 'LED_Green (Armed)', ebazPin: 'W13', headerGroup: 'LED', ioStandard: 'LVCMOS33', direction: 'out' },
    ],
  },

  // 3. dual_uart_logger
  {
    key: 'dual_uart_logger',
    name: 'dual_uart_logger',
    title: '03. Dual PL UARTLite + MicroSD FatFs Logger',
    description:
      'High-baud PL AXI UARTLite capture buffered through AXI FIFO and AXI DMA into PS FatFs MicroSD card.',
    status: 'draft',
    clockFreqMhz: 50,
    sshHost: '192.168.1.102',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('u_clk', 'clock_gen', 48, 160),
      makeNode('u_uart', 'axi_uartlite', 240, 160),
      makeNode('u_fifo', 'fifo_buffer', 432, 160),
      makeNode('u_dma', 'dma_controller', 432, 320),
      makeNode('u_sd', 'ps_sd_fatfs', 640, 160),
      makeNode('u_sink', 'telemetry_sink', 640, 320),
    ],
    edges: [
      edge('ue1', 'u_clk', 'clk0', 'u_uart', 'clk', 'clock'),
      edge('ue2', 'u_uart', 'm_axis', 'u_fifo', 's_axis', 'axi_stream'),
      edge('ue3', 'u_fifo', 'm_axis', 'u_dma', 's_axis_s2mm', 'axi_stream'),
      edge('ue4', 'u_dma', 'm_axi_s2mm', 'u_sd', 'data_in', 'axi_mm'),
      edge('ue5', 'u_dma', 'm_axi_s2mm', 'u_sink', 'in_stream', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'u_clk', signalName: 'PL_XTAL_50MHz', ebazPin: 'N18', headerGroup: 'PL_XTAL', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'u_uart', signalName: 'UART0_RX', ebazPin: 'V20', headerGroup: 'DATA3', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'u_uart', signalName: 'UART0_TX', ebazPin: 'U20', headerGroup: 'DATA3', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'u_sd', signalName: 'SD_CLK', ebazPin: 'MIO40', headerGroup: 'SD', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'u_sink', signalName: 'LED_Red (Write)', ebazPin: 'W14', headerGroup: 'LED', ioStandard: 'LVCMOS33', direction: 'out' },
    ],
  },

  // 4. sdr_hf_ddc_receiver
  {
    key: 'sdr_hf_ddc',
    name: 'sdr_hf_ddc_receiver',
    title: '04. HF SDR DDC Receiver (NCO + CIC + PS Demod)',
    description:
      'Direct-sampling 125 MSPS HF SDR receiver using PL DDS NCO, SDR DDC channelizer, CIC decimator, AXI DMA, and FreeRTOS FM/SSB demodulator.',
    status: 'bitstream_ready',
    clockFreqMhz: 50,
    sshHost: '192.168.1.103',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('s4_clk', 'clock_gen', 32, 96),
      makeNode('s4_adc', 'adc_capture', 144, 224),
      makeNode('s4_dds', 'signal_source', 144, 384),
      makeNode('s4_ddc', 'sdr_ddc', 344, 224),
      makeNode('s4_cic', 'cic_decimator', 344, 384),
      makeNode('s4_dma', 'dma_controller', 544, 144),
      makeNode('s4_cma', 'memory_cma', 544, 304),
      makeNode('s4_ps', 'ps_sdr_task', 736, 224),
    ],
    edges: [
      edge('e4_1', 's4_clk', 'clk0', 's4_adc', 'clk', 'clock'),
      edge('e4_2', 's4_clk', 'clk0', 's4_dds', 'clk', 'clock'),
      edge('e4_3', 's4_adc', 'm_axis', 's4_ddc', 'rf_in', 'axi_stream'),
      edge('e4_4', 's4_dds', 'm_axis', 's4_cic', 's_axis', 'axi_stream'),
      edge('e4_5', 's4_ddc', 'iq_out', 's4_dma', 's_axis_s2mm', 'axi_stream'),
      edge('e4_6', 's4_dma', 'm_axi_s2mm', 's4_cma', 's_axi_hp0', 'axi_mm'),
      edge('e4_7', 's4_cma', 'dma_out', 's4_ps', 'iq_in', 'axi_mm'),
    ],
    pins: [
      { nodeId: 's4_clk', signalName: 'PL_XTAL_50MHz', ebazPin: 'N18', headerGroup: 'PL_XTAL', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 's4_adc', signalName: 'RF_ADC_P', ebazPin: 'F19', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 's4_adc', signalName: 'RF_ADC_N', ebazPin: 'F20', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'in' },
    ],
  },

  // 5. sdr_qpsk_transceiver
  {
    key: 'sdr_qpsk_txrx',
    name: 'sdr_qpsk_transceiver',
    title: '05. QPSK SDR Modem (Costas + Viterbi + DUC/DAC)',
    description:
      'Full PL QPSK modem featuring Costas carrier recovery, QAM/PSK soft slicer, Viterbi FEC decoder, AGC, DUC upconverter, and ODDR DAC output.',
    status: 'draft',
    clockFreqMhz: 125,
    sshHost: '192.168.1.104',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('s5_mmcm', 'clock_wiz', 32, 128),
      makeNode('s5_agc', 'agc_rssi', 224, 64),
      makeNode('s5_costas', 'costas_pll', 224, 208),
      makeNode('s5_qam', 'qam_demod', 416, 128),
      makeNode('s5_vit', 'viterbi_fec', 416, 272),
      makeNode('s5_duc', 'sdr_duc', 608, 64),
      makeNode('s5_dac', 'dac_tx_lvds', 608, 208),
      makeNode('s5_ps', 'ps_sdr_task', 608, 352),
    ],
    edges: [
      edge('e5_1', 's5_mmcm', 'clk_out1', 's5_dac', 'clk', 'clock'),
      edge('e5_2', 's5_agc', 'iq_out', 's5_costas', 'iq_in', 'axi_stream'),
      edge('e5_3', 's5_costas', 'sync_out', 's5_qam', 'sym_in', 'axi_stream'),
      edge('e5_4', 's5_qam', 'llr_out', 's5_vit', 'llr_in', 'axi_stream'),
      edge('e5_5', 's5_duc', 'rf_out', 's5_dac', 's_axis', 'axi_stream'),
      edge('e5_6', 's5_vit', 'bits_out', 's5_ps', 'iq_in', 'axi_mm'),
    ],
    pins: [
      { nodeId: 's5_mmcm', signalName: 'PL_XTAL_50MHz', ebazPin: 'N18', headerGroup: 'PL_XTAL', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 's5_dac', signalName: 'DAC_TX_D0', ebazPin: 'D20', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'out' },
    ],
  },

  // 6. audio_i2s_dsp_mixer
  {
    key: 'audio_i2s_mixer',
    name: 'audio_i2s_dsp_mixer',
    title: '06. Hi-Fi I2S Audio Mixer & Biquad IIR EQ',
    description:
      '24-bit 96kHz I2S PL receiver/transmitter with hardware 4-channel Audio Mixer, 4-SOS Biquad IIR equalizer, and PS FreeRTOS codec ring buffer.',
    status: 'deployed',
    clockFreqMhz: 50,
    sshHost: '192.168.1.105',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('a6_mmcm', 'clock_wiz', 32, 160),
      makeNode('a6_rx', 'i2s_rx', 224, 160),
      makeNode('a6_mix', 'audio_mixer', 416, 96),
      makeNode('a6_iir', 'iir_biquad', 416, 240),
      makeNode('a6_tx', 'i2s_tx', 624, 160),
      makeNode('a6_ps', 'ps_audio_codec', 624, 320),
    ],
    edges: [
      edge('e6_1', 'a6_mmcm', 'clk_out1', 'a6_rx', 'clk', 'clock'),
      edge('e6_2', 'a6_rx', 'm_axis', 'a6_mix', 's_axis', 'axi_stream'),
      edge('e6_3', 'a6_mix', 'm_axis', 'a6_iir', 's_axis', 'axi_stream'),
      edge('e6_4', 'a6_iir', 'm_axis', 'a6_tx', 's_axis', 'axi_stream'),
      edge('e6_5', 'a6_iir', 'm_axis', 'a6_ps', 'pcm_in', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'a6_rx', signalName: 'I2S_RX_DATA', ebazPin: 'M20', headerGroup: 'DATA2', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'a6_tx', signalName: 'I2S_TX_DATA', ebazPin: 'M18', headerGroup: 'DATA2', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'a6_mmcm', signalName: 'PL_XTAL_50MHz', ebazPin: 'N18', headerGroup: 'PL_XTAL', ioStandard: 'LVCMOS33', direction: 'in' },
    ],
  },

  // 7. mems_pdm_beamformer
  {
    key: 'mems_pdm_beamformer',
    name: 'mems_pdm_beamformer',
    title: '07. MEMS PDM Mic Array & TDM Beamformer',
    description:
      'PDM MEMS microphone CIC decimator feeding 8-channel TDM audio framer, 128-tap FIR beamformer, AXI DMA, and FreeRTOS audio task.',
    status: 'draft',
    clockFreqMhz: 50,
    sshHost: '192.168.1.106',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('a7_clk', 'clock_gen', 32, 144),
      makeNode('a7_pdm', 'pdm_mic', 176, 80),
      makeNode('a7_tdm', 'tdm_audio', 176, 240),
      makeNode('a7_fir', 'fir_filter', 384, 160),
      makeNode('a7_dma', 'dma_controller', 576, 80),
      makeNode('a7_cma', 'memory_cma', 576, 240),
      makeNode('a7_ps', 'ps_audio_codec', 752, 240),
    ],
    edges: [
      edge('e7_1', 'a7_clk', 'clk0', 'a7_tdm', 'clk', 'clock'),
      edge('e7_2', 'a7_clk', 'clk0', 'a7_fir', 'clk', 'clock'),
      edge('e7_3', 'a7_pdm', 'm_axis', 'a7_fir', 'din', 'axi_stream'),
      edge('e7_4', 'a7_fir', 'dout', 'a7_dma', 's_axis_s2mm', 'axi_stream'),
      edge('e7_5', 'a7_dma', 'm_axi_s2mm', 'a7_cma', 's_axi_hp0', 'axi_mm'),
      edge('e7_6', 'a7_cma', 'dma_out', 'a7_ps', 'pcm_in', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'a7_pdm', signalName: 'PDM_MIC_DATA', ebazPin: 'K19', headerGroup: 'DATA2', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'a7_tdm', signalName: 'TDM_FSYNC', ebazPin: 'L16', headerGroup: 'DATA2', ioStandard: 'LVCMOS33', direction: 'out' },
    ],
  },

  // 8. hdmi_pattern_colorbar
  {
    key: 'hdmi_colorbar',
    name: 'hdmi_pattern_colorbar',
    title: '08. HDMI 720p60 Framebuffer & TMDS Output',
    description:
      'DDR3 FreeRTOS framebuffer streamed via AXI VDMA through AXI4-Stream Video Timing generator into DATA3 TMDS HDMI serializer.',
    status: 'bitstream_ready',
    clockFreqMhz: 74,
    sshHost: '192.168.1.107',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('v8_mmcm', 'clock_wiz', 40, 112),
      makeNode('v8_rst', 'proc_reset', 40, 272),
      makeNode('v8_fb', 'ps_framebuf', 240, 112),
      makeNode('v8_vdma', 'axi_vdma', 432, 112),
      makeNode('v8_vga', 'vga_sync', 624, 112),
      makeNode('v8_hdmi', 'hdmi_tx', 624, 272),
    ],
    edges: [
      edge('e8_1', 'v8_mmcm', 'clk_out1', 'v8_rst', 'slowest_clk', 'clock'),
      edge('e8_2', 'v8_fb', 'fb_out', 'v8_vdma', 's_axis_s2mm', 'axi_stream'),
      edge('e8_3', 'v8_vdma', 'm_axis_mm2s', 'v8_vga', 's_axis', 'axi_stream'),
      edge('e8_4', 'v8_vga', 'vid_out', 'v8_hdmi', 'vid_in', 'axi_stream'),
    ],
    pins: [
      { nodeId: 'v8_mmcm', signalName: 'PL_XTAL_50MHz', ebazPin: 'N18', headerGroup: 'PL_XTAL', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'v8_hdmi', signalName: 'HDMI_TMDS_D2P', ebazPin: 'V20', headerGroup: 'DATA3', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'v8_hdmi', signalName: 'HDMI_TMDS_D2N', ebazPin: 'U19', headerGroup: 'DATA3', ioStandard: 'LVCMOS33', direction: 'out' },
    ],
  },

  // 9. hdmi_sobel_vision
  {
    key: 'hdmi_sobel_vision',
    name: 'hdmi_sobel_vision',
    title: '09. DVP Camera + Sobel Edge + HDMI Pipeline',
    description:
      'Real-time OV5640 DVP camera capture on DATA1 -> Color Space Converter -> HLS 3x3 Sobel Edge filter -> AXI VDMA -> HDMI out.',
    status: 'draft',
    clockFreqMhz: 50,
    sshHost: '192.168.1.108',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('v9_clk', 'clock_gen', 32, 128),
      makeNode('v9_cam', 'dvp_cam', 160, 128),
      makeNode('v9_csc', 'csc_rgb_yuv', 352, 128),
      makeNode('v9_sobel', 'sobel_video', 352, 272),
      makeNode('v9_vdma', 'axi_vdma', 544, 128),
      makeNode('v9_fb', 'ps_framebuf', 544, 288),
      makeNode('v9_hdmi', 'hdmi_tx', 736, 128),
    ],
    edges: [
      edge('e9_1', 'v9_clk', 'clk0', 'v9_cam', 'pclk', 'clock'),
      edge('e9_2', 'v9_cam', 'm_axis', 'v9_csc', 's_axis', 'axi_stream'),
      edge('e9_3', 'v9_csc', 'm_axis', 'v9_sobel', 's_axis', 'axi_stream'),
      edge('e9_4', 'v9_sobel', 'm_axis', 'v9_vdma', 's_axis_s2mm', 'axi_stream'),
      edge('e9_5', 'v9_vdma', 'm_axis_mm2s', 'v9_hdmi', 'vid_in', 'axi_stream'),
      edge('e9_6', 'v9_vdma', 'm_axis_mm2s', 'v9_fb', 'fb_in', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'v9_cam', signalName: 'DVP_PCLK', ebazPin: 'H17', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'v9_hdmi', signalName: 'HDMI_TMDS_CLK', ebazPin: 'P19', headerGroup: 'DATA3', ioStandard: 'LVCMOS33', direction: 'out' },
    ],
  },

  // 10. eth_gmii_udp_streamer
  {
    key: 'eth_udp_streamer',
    name: 'eth_gmii_udp_streamer',
    title: '10. EBAZ4205 EMIO Ethernet UDP IQ Streamer',
    description:
      'Dual-channel DDR ADC capture packetized in PL UDP Offload MAC over EBAZ4205 EMIO GMII IP101GA PHY + FreeRTOS lwIP control server.',
    status: 'deployed',
    clockFreqMhz: 50,
    sshHost: '192.168.1.109',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('n10_clk', 'clock_gen', 32, 160),
      makeNode('n10_adc', 'adc_dual_ddr', 208, 160),
      makeNode('n10_fifo', 'fifo_buffer', 400, 160),
      makeNode('n10_udp', 'udp_offload', 400, 320),
      makeNode('n10_gmii', 'emio_gmii', 608, 160),
      makeNode('n10_lwip', 'ps_lwip', 608, 320),
    ],
    edges: [
      edge('e10_1', 'n10_clk', 'clk0', 'n10_adc', 'clk', 'clock'),
      edge('e10_2', 'n10_adc', 'm_axis', 'n10_fifo', 's_axis', 'axi_stream'),
      edge('e10_3', 'n10_fifo', 'm_axis', 'n10_udp', 's_axis', 'axi_stream'),
      edge('e10_4', 'n10_udp', 'm_axis', 'n10_lwip', 'net_in', 'axi_mm'),
      edge('e10_5', 'n10_lwip', 'net_tx', 'n10_gmii', 'ps_gmii', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'n10_gmii', signalName: 'GMII_TXD0', ebazPin: 'W18', headerGroup: 'EMIO_ETH', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'n10_gmii', signalName: 'GMII_RXD0', ebazPin: 'Y16', headerGroup: 'EMIO_ETH', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'n10_adc', signalName: 'DDR_ADC_CH0', ebazPin: 'H18', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'in' },
    ],
  },

  // 11. pl_spectrum_analyzer
  {
    key: 'pl_spectrum_analyzer',
    name: 'pl_spectrum_analyzer',
    title: '11. Hardware Pipelined FFT + CORDIC Magnitude',
    description:
      'Full PL spectral pipeline: ADC -> DSP48 complex multiplier -> Xilinx Pipelined FFT v9.1 -> CORDIC magnitude -> AXI DMA -> lwIP WebSocket.',
    status: 'bitstream_ready',
    clockFreqMhz: 100,
    sshHost: '192.168.1.110',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('p11_clk', 'clock_gen', 32, 128),
      makeNode('p11_adc', 'adc_capture', 160, 224),
      makeNode('p11_cmpy', 'complex_mult', 352, 128),
      makeNode('p11_fft', 'fft_pl_ip', 352, 288),
      makeNode('p11_cordic', 'cordic_ip', 544, 288),
      makeNode('p11_dma', 'dma_controller', 544, 96),
      makeNode('p11_cma', 'memory_cma', 720, 96),
      makeNode('p11_lwip', 'ps_lwip', 720, 272),
    ],
    edges: [
      edge('e11_1', 'p11_clk', 'clk0', 'p11_adc', 'clk', 'clock'),
      edge('e11_2', 'p11_adc', 'm_axis', 'p11_cmpy', 's_axis_a', 'axi_stream'),
      edge('e11_3', 'p11_cmpy', 'm_axis', 'p11_fft', 's_axis', 'axi_stream'),
      edge('e11_4', 'p11_fft', 'm_axis', 'p11_cordic', 's_axis', 'axi_stream'),
      edge('e11_5', 'p11_cordic', 'm_axis', 'p11_dma', 's_axis_s2mm', 'axi_stream'),
      edge('e11_6', 'p11_dma', 'm_axi_s2mm', 'p11_cma', 's_axi_hp0', 'axi_mm'),
      edge('e11_7', 'p11_cma', 'dma_out', 'p11_lwip', 'net_in', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'p11_clk', signalName: 'PL_XTAL_50MHz', ebazPin: 'N18', headerGroup: 'PL_XTAL', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'p11_adc', signalName: 'ADC_LVDS_P', ebazPin: 'F19', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'in' },
    ],
  },

  // 12. xadc_thermal_monitor
  {
    key: 'xadc_thermal',
    name: 'xadc_thermal_monitor',
    title: '12. Zynq XADC Die Temp + ILA + Kalman Estimator',
    description:
      'On-chip Zynq XADC sensor telemetry with AXI SmartConnect, JTAG ILA debug probe, and FreeRTOS NEON Kalman thermal filter.',
    status: 'draft',
    clockFreqMhz: 50,
    sshHost: '192.168.1.111',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('x12_fclk', 'ps_fclk', 48, 128),
      makeNode('x12_xadc', 'xadc_wiz', 240, 128),
      makeNode('x12_ila', 'ila_probe', 240, 288),
      makeNode('x12_ic', 'axi_interconnect', 448, 128),
      makeNode('x12_kal', 'ps_kalman', 640, 128),
      makeNode('x12_sink', 'telemetry_sink', 640, 288),
    ],
    edges: [
      edge('e12_1', 'x12_fclk', 'fclk0', 'x12_ila', 'clk', 'clock'),
      edge('e12_2', 'x12_xadc', 'm_axis', 'x12_ila', 'probe0', 'axi_stream'),
      edge('e12_3', 'x12_xadc', 'm_axis', 'x12_ic', 's00_axi', 'axi_mm'),
      edge('e12_4', 'x12_ic', 'm00_axi', 'x12_kal', 'meas_in', 'axi_mm'),
      edge('e12_5', 'x12_kal', 'state_out', 'x12_sink', 'in_stream', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'x12_sink', signalName: 'LED_Green (Health)', ebazPin: 'W13', headerGroup: 'LED', ioStandard: 'LVCMOS33', direction: 'out' },
    ],
  },

  // 13. i2c_spi_sensor_hub
  {
    key: 'i2c_spi_hub',
    name: 'i2c_spi_sensor_hub',
    title: '13. PL I2C + Quad-SPI + RTC Sensor Data Hub',
    description:
      'Multi-bus sensor aggregator combining PL AXI IIC, PL AXI Quad-SPI, PL GPIO, PS MIO26/27 DS1307 RTC timestamps, and SD FatFs logging.',
    status: 'bitstream_ready',
    clockFreqMhz: 50,
    sshHost: '192.168.1.112',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('b13_clk', 'clock_gen', 32, 160),
      makeNode('b13_iic', 'axi_iic', 240, 80),
      makeNode('b13_spi', 'axi_qspi', 240, 224),
      makeNode('b13_gpio', 'gpio_pin', 448, 80),
      makeNode('b13_rtc', 'ps_mio_i2c', 448, 224),
      makeNode('b13_sd', 'ps_sd_fatfs', 656, 160),
    ],
    edges: [
      edge('e13_1', 'b13_clk', 'clk0', 'b13_iic', 'clk', 'clock'),
      edge('e13_2', 'b13_clk', 'clk0', 'b13_spi', 'clk', 'clock'),
      edge('e13_3', 'b13_iic', 'iic_io', 'b13_gpio', 's_axi', 'control'),
      edge('e13_4', 'b13_rtc', 'i2c_out', 'b13_sd', 'data_in', 'axi_mm'),
      edge('e13_5', 'b13_spi', 'spi_io', 'b13_sd', 'data_in', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'b13_iic', signalName: 'PL_I2C_SCL', ebazPin: 'C20', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'inout' },
      { nodeId: 'b13_spi', signalName: 'PL_SPI_SCK', ebazPin: 'B19', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'b13_gpio', signalName: 'LED_Green', ebazPin: 'W13', headerGroup: 'LED', ioStandard: 'LVCMOS33', direction: 'out' },
    ],
  },

  // 14. radar_chirp_correlator
  {
    key: 'radar_chirp',
    name: 'radar_chirp_correlator',
    title: '14. FMCW Radar Chirp Gen & Matched FFT Correlator',
    description:
      'DDS chirp synthesis to ODDR DAC, simultaneous Dual-Ch IDDR ADC echo capture, DSP48 mixing, PL FFT range compression, and PS NEON Doppler FFT.',
    status: 'draft',
    clockFreqMhz: 125,
    sshHost: '192.168.1.113',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('r14_mmcm', 'clock_wiz', 24, 144),
      makeNode('r14_dds', 'signal_source', 208, 64),
      makeNode('r14_dac', 'dac_tx_lvds', 400, 64),
      makeNode('r14_adc', 'adc_dual_ddr', 208, 240),
      makeNode('r14_cmpy', 'complex_mult', 400, 240),
      makeNode('r14_fft', 'fft_pl_ip', 592, 240),
      makeNode('r14_dma', 'dma_controller', 592, 64),
      makeNode('r14_ps', 'fft_dsp', 768, 160),
    ],
    edges: [
      edge('e14_1', 'r14_mmcm', 'clk_out1', 'r14_dds', 'clk', 'clock'),
      edge('e14_2', 'r14_dds', 'm_axis', 'r14_dac', 's_axis', 'axi_stream'),
      edge('e14_3', 'r14_mmcm', 'clk_out1', 'r14_adc', 'clk', 'clock'),
      edge('e14_4', 'r14_adc', 'm_axis', 'r14_cmpy', 's_axis_a', 'axi_stream'),
      edge('e14_5', 'r14_cmpy', 'm_axis', 'r14_fft', 's_axis', 'axi_stream'),
      edge('e14_6', 'r14_fft', 'm_axis', 'r14_dma', 's_axis_s2mm', 'axi_stream'),
      edge('e14_7', 'r14_dma', 'm_axi_s2mm', 'r14_ps', 'in_data', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'r14_dac', signalName: 'CHIRP_DAC_OUT', ebazPin: 'D20', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'r14_adc', signalName: 'ECHO_ADC_IN', ebazPin: 'H18', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'in' },
    ],
  },

  // 15. sonar_agc_biquad
  {
    key: 'sonar_agc_biquad',
    name: 'sonar_agc_biquad',
    title: '15. Hydrophone Sonar AGC + Gain + Biquad Filter',
    description:
      'LVDS hydrophone ADC capture with hardware RSSI AGC, Q15 gain scaling, 4-SOS Biquad bandpass filter, AXI FIFO, and NEON spectral classification.',
    status: 'draft',
    clockFreqMhz: 50,
    sshHost: '192.168.1.114',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('h15_clk', 'clock_gen', 32, 160),
      makeNode('h15_adc', 'adc_capture', 192, 160),
      makeNode('h15_agc', 'agc_rssi', 384, 80),
      makeNode('h15_gain', 'math_gain', 384, 240),
      makeNode('h15_iir', 'iir_biquad', 576, 160),
      makeNode('h15_fifo', 'fifo_buffer', 576, 320),
      makeNode('h15_fft', 'fft_dsp', 752, 224),
    ],
    edges: [
      edge('e15_1', 'h15_clk', 'clk0', 'h15_adc', 'clk', 'clock'),
      edge('e15_2', 'h15_adc', 'm_axis', 'h15_agc', 'iq_in', 'axi_stream'),
      edge('e15_3', 'h15_agc', 'iq_out', 'h15_gain', 'in_a', 'axi_stream'),
      edge('e15_4', 'h15_gain', 'out_y', 'h15_iir', 's_axis', 'axi_stream'),
      edge('e15_5', 'h15_iir', 'm_axis', 'h15_fifo', 's_axis', 'axi_stream'),
      edge('e15_6', 'h15_fifo', 'm_axis', 'h15_fft', 'in_data', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'h15_adc', signalName: 'HYDRO_ADC_P', ebazPin: 'F19', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'h15_adc', signalName: 'HYDRO_ADC_N', ebazPin: 'F20', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'in' },
    ],
  },

  // 16. imu_kalman_stabilizer
  {
    key: 'imu_kalman_gimbal',
    name: 'imu_kalman_stabilizer',
    title: '16. 6-DOF IMU Kalman + CORDIC + PWM Gimbal',
    description:
      'SPI/I2C IMU fusion using hardware CORDIC trig accelerator, FreeRTOS NEON Kalman EKF estimator, PID loop, and 6-Ch brushless gimbal PWM.',
    status: 'bitstream_ready',
    clockFreqMhz: 100,
    sshHost: '192.168.1.115',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('g16_fclk', 'ps_fclk', 32, 160),
      makeNode('g16_spi', 'axi_qspi', 224, 80),
      makeNode('g16_iic', 'axi_iic', 224, 240),
      makeNode('g16_cordic', 'cordic_ip', 416, 160),
      makeNode('g16_kal', 'ps_kalman', 608, 80),
      makeNode('g16_pid', 'ps_pid_ctrl', 608, 240),
      makeNode('g16_pwm', 'axi_pwm', 784, 240),
    ],
    edges: [
      edge('e16_1', 'g16_fclk', 'fclk0', 'g16_spi', 'clk', 'clock'),
      edge('e16_2', 'g16_fclk', 'fclk0', 'g16_iic', 'clk', 'clock'),
      edge('e16_3', 'g16_spi', 'spi_io', 'g16_cordic', 's_axis', 'axi_stream'),
      edge('e16_4', 'g16_cordic', 'm_axis', 'g16_kal', 'meas_in', 'axi_mm'),
      edge('e16_5', 'g16_kal', 'state_out', 'g16_pid', 'fb_in', 'axi_mm'),
      edge('e16_6', 'g16_pid', 'cmd_out', 'g16_pwm', 'duty_in', 'control'),
    ],
    pins: [
      { nodeId: 'g16_spi', signalName: 'IMU_SPI_SCK', ebazPin: 'B19', headerGroup: 'DATA1', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'g16_pwm', signalName: 'GIMBAL_PWM_A', ebazPin: 'L16', headerGroup: 'DATA2', ioStandard: 'LVCMOS33', direction: 'out' },
    ],
  },

  // 17. audio_fft_visualizer
  {
    key: 'audio_hdmi_viz',
    name: 'audio_fft_visualizer',
    title: '17. Live I2S Audio FFT HDMI Waterfall Visualizer',
    description:
      'Captures stereo I2S audio in PL, runs Xilinx Pipelined FFT, renders spectrum bars to DDR3 framebuffer, and drives 720p HDMI via VDMA.',
    status: 'draft',
    clockFreqMhz: 50,
    sshHost: '192.168.1.116',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('v17_clk', 'clock_gen', 32, 160),
      makeNode('v17_i2s', 'i2s_rx', 208, 160),
      makeNode('v17_fft', 'fft_pl_ip', 400, 160),
      makeNode('v17_fb', 'ps_framebuf', 400, 320),
      makeNode('v17_vdma', 'axi_vdma', 592, 160),
      makeNode('v17_vga', 'vga_sync', 768, 160),
      makeNode('v17_hdmi', 'hdmi_tx', 768, 320),
    ],
    edges: [
      edge('e17_1', 'v17_clk', 'clk0', 'v17_i2s', 'clk', 'clock'),
      edge('e17_2', 'v17_i2s', 'm_axis', 'v17_fft', 's_axis', 'axi_stream'),
      edge('e17_3', 'v17_fft', 'm_axis', 'v17_fb', 'fb_in', 'axi_mm'),
      edge('e17_4', 'v17_fb', 'fb_out', 'v17_vdma', 's_axis_s2mm', 'axi_stream'),
      edge('e17_5', 'v17_vdma', 'm_axis_mm2s', 'v17_vga', 's_axis', 'axi_stream'),
      edge('e17_6', 'v17_vga', 'vid_out', 'v17_hdmi', 'vid_in', 'axi_stream'),
    ],
    pins: [
      { nodeId: 'v17_i2s', signalName: 'I2S_SDATA_IN', ebazPin: 'M20', headerGroup: 'DATA2', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'v17_hdmi', signalName: 'HDMI_TMDS_OUT', ebazPin: 'V20', headerGroup: 'DATA3', ioStandard: 'LVCMOS33', direction: 'out' },
    ],
  },

  // 18. emio_eth_logic_probe
  {
    key: 'emio_eth_ila',
    name: 'emio_eth_logic_probe',
    title: '18. EMIO Ethernet Packet Capture + ILA Analyzer',
    description:
      'Hardware packet inspection bridge capturing EMIO GMII traffic via AXI SmartConnect, UDP Offload MAC, ILA JTAG probe, and lwIP diagnostics.',
    status: 'draft',
    clockFreqMhz: 50,
    sshHost: '192.168.1.117',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('e18_clk', 'clock_gen', 32, 160),
      makeNode('e18_ila', 'ila_probe', 224, 96),
      makeNode('e18_ic', 'axi_interconnect', 224, 256),
      makeNode('e18_udp', 'udp_offload', 432, 176),
      makeNode('e18_lwip', 'ps_lwip', 624, 176),
      makeNode('e18_gmii', 'emio_gmii', 624, 320),
    ],
    edges: [
      edge('e18_1', 'e18_clk', 'clk0', 'e18_ila', 'clk', 'clock'),
      edge('e18_2', 'e18_udp', 'm_axis', 'e18_ila', 'probe0', 'axi_stream'),
      edge('e18_3', 'e18_ic', 'm00_axi', 'e18_udp', 's_axis', 'axi_stream'),
      edge('e18_4', 'e18_udp', 'm_axis', 'e18_lwip', 'net_in', 'axi_mm'),
      edge('e18_5', 'e18_lwip', 'net_tx', 'e18_gmii', 'ps_gmii', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'e18_gmii', signalName: 'GMII_TX_EN', ebazPin: 'U15', headerGroup: 'EMIO_ETH', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'e18_gmii', signalName: 'GMII_RX_DV', ebazPin: 'V18', headerGroup: 'EMIO_ETH', ioStandard: 'LVCMOS33', direction: 'in' },
    ],
  },

  // 19. multi_channel_tdm_sd
  {
    key: 'tdm_8ch_sd_rec',
    name: 'multi_channel_tdm_sd',
    title: '19. 8-Channel TDM Field Recorder to MicroSD',
    description:
      'Multi-channel TDM audio recorder with MMCM audio clock, CIC sample-rate converter, AXI DMA, CMA DDR3 ring pool, and FatFs SD card writer.',
    status: 'bitstream_ready',
    clockFreqMhz: 50,
    sshHost: '192.168.1.118',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('m19_mmcm', 'clock_wiz', 32, 160),
      makeNode('m19_tdm', 'tdm_audio', 224, 160),
      makeNode('m19_cic', 'cic_decimator', 416, 160),
      makeNode('m19_dma', 'dma_controller', 416, 320),
      makeNode('m19_cma', 'memory_cma', 624, 160),
      makeNode('m19_sd', 'ps_sd_fatfs', 624, 320),
    ],
    edges: [
      edge('e19_1', 'm19_mmcm', 'clk_out1', 'm19_tdm', 'clk', 'clock'),
      edge('e19_2', 'm19_tdm', 'm_axis', 'm19_cic', 's_axis', 'axi_stream'),
      edge('e19_3', 'm19_cic', 'm_axis', 'm19_dma', 's_axis_s2mm', 'axi_stream'),
      edge('e19_4', 'm19_dma', 'm_axi_s2mm', 'm19_cma', 's_axi_hp0', 'axi_mm'),
      edge('e19_5', 'm19_cma', 'dma_out', 'm19_sd', 'data_in', 'axi_mm'),
    ],
    pins: [
      { nodeId: 'm19_tdm', signalName: 'TDM_DATA_IN', ebazPin: 'L16', headerGroup: 'DATA2', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'm19_sd', signalName: 'SDIO0_CLK', ebazPin: 'MIO40', headerGroup: 'SD', ioStandard: 'LVCMOS33', direction: 'out' },
    ],
  },

  // 20. ebaz_full_bringup_soc
  {
    key: 'ebaz_full_bringup',
    name: 'ebaz_full_bringup_soc',
    title: '20. EBAZ4205 Full Board Bring-Up & HLS Test SoC',
    description:
      'Complete EBAZ4205 board bring-up SoC combining PL XTAL, Proc Reset, Custom HWH/HLS Cores, GPIO LEDs, UARTLite, I2C, RTC, EMIO Ethernet, and FreeRTOS Telemetry.',
    status: 'deployed',
    clockFreqMhz: 50,
    sshHost: '192.168.1.100',
    uartPort: '/dev/ttyUSB0',
    nodes: [
      makeNode('b20_clk', 'clock_gen', 32, 96),
      makeNode('b20_rst', 'proc_reset', 32, 240),
      makeNode('b20_hls', 'hw_accel', 224, 96),
      makeNode('b20_hwh', 'hwh_core', 224, 240),
      makeNode('b20_gpio', 'gpio_pin', 416, 64),
      makeNode('b20_uart', 'axi_uartlite', 416, 208),
      makeNode('b20_iic', 'axi_iic', 416, 352),
      makeNode('b20_rtc', 'ps_mio_i2c', 608, 64),
      makeNode('b20_gmii', 'emio_gmii', 608, 208),
      makeNode('b20_lwip', 'ps_lwip', 608, 352),
      makeNode('b20_sink', 'telemetry_sink', 784, 208),
    ],
    edges: [
      edge('e20_1', 'b20_clk', 'clk0', 'b20_rst', 'slowest_clk', 'clock'),
      edge('e20_2', 'b20_clk', 'clk0', 'b20_uart', 'clk', 'clock'),
      edge('e20_3', 'b20_clk', 'clk0', 'b20_iic', 'clk', 'clock'),
      edge('e20_4', 'b20_hls', 'm_axis', 'b20_hwh', 's_axi', 'axi_stream'),
      edge('e20_5', 'b20_uart', 'm_axis', 'b20_lwip', 'net_in', 'axi_mm'),
      edge('e20_6', 'b20_lwip', 'net_tx', 'b20_gmii', 'ps_gmii', 'axi_mm'),
      edge('e20_7', 'b20_rtc', 'i2c_out', 'b20_sink', 'in_stream', 'axi_mm'),
      edge('e20_8', 'b20_hls', 'ap_irq', 'b20_sink', 'in_stream', 'irq', 'IRQ_F2P[0]'),
    ],
    pins: [
      { nodeId: 'b20_clk', signalName: 'PL_XTAL_50MHz', ebazPin: 'N18', headerGroup: 'PL_XTAL', ioStandard: 'LVCMOS33', direction: 'in' },
      { nodeId: 'b20_gpio', signalName: 'LED_Green', ebazPin: 'W13', headerGroup: 'LED', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'b20_gpio', signalName: 'LED_Red', ebazPin: 'W14', headerGroup: 'LED', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'b20_gmii', signalName: 'GMII_TXD0', ebazPin: 'W18', headerGroup: 'EMIO_ETH', ioStandard: 'LVCMOS33', direction: 'out' },
      { nodeId: 'b20_uart', signalName: 'UART_RX', ebazPin: 'V20', headerGroup: 'DATA3', ioStandard: 'LVCMOS33', direction: 'in' },
    ],
  },
];

export function getPresetByKey(key: string): PresetProjectSpec {
  return PRESET_PROJECTS.find((p) => p.key === key) || PRESET_PROJECTS[0];
}
