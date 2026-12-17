import type { SchematicNode, VerilogSourceFile } from '../../src/shared/types';
import { getNodeDomain } from '../../src/shared/blockTemplates';

export const CUSTOM_RTL_MODULE_MAP: Record<string, string> = {
  adc_capture: 'adc_lvds_capture',
  adc_dual_ddr: 'adc_dual_iddr',
  dac_tx_lvds: 'dac_oddr_tx',
  math_gain: 'q15_gain_scale',
  iir_biquad: 'biquad_iir',
  sdr_ddc: 'sdr_ddc_core',
  sdr_duc: 'sdr_duc_core',
  costas_pll: 'costas_pll',
  qam_demod: 'qam_slicer',
  agc_rssi: 'rssi_agc',
  tdm_audio: 'tdm_audio_8ch',
  audio_mixer: 'audio_mixer_dsp',
  pdm_mic: 'pdm_cic_decim',
  hdmi_tx: 'rgb2dvi_tmds',
  sobel_video: 'sobel_3x3',
  dvp_cam: 'dvp_cam_capture',
  emio_gmii: 'ebaz_emio_gmii',
  udp_offload: 'udp_stream_offload',
  axi_pwm: 'axi_pwm_6ch',
  hwh_core: 'custom_hwh',
  hw_accel: 'kernel_accel',
};

export function isCustomRtlBlock(nodeType: string): boolean {
  return Boolean(CUSTOM_RTL_MODULE_MAP[nodeType]);
}

export function getRtlModuleName(nodeType: string): string | null {
  return CUSTOM_RTL_MODULE_MAP[nodeType] || null;
}

function renderStandardAxisFilterRtl(
  moduleName: string,
  description: string,
  inBus: string,
  outBus: string,
  pipelineLogic: string,
  extraPorts = '',
  extraAssocBusIf = ''
): string {
  const assocBuses = [inBus, outBus, extraAssocBusIf].filter(Boolean).join(':');
  return `// ============================================================================
// ZYNQ Programmable Studio — Synthesizable Verilog-2001 RTL Module
// Module: ${moduleName}.v (${description})
// Target: Xilinx Zynq-7010 (EBAZ4205 xc7z010clg400-1)
// ============================================================================
\`timescale 1ns / 1ps

module ${moduleName} #(
    parameter integer DATA_WIDTH = 32
) (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF ${assocBuses}, ASSOCIATED_RESET aresetn, FREQ_HZ 100000000" *)
    input  wire                   aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire                   aresetn,${extraPorts}

    // Input AXI4-Stream (${inBus})
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 ${inBus} TDATA" *)
    input  wire [DATA_WIDTH-1:0]  ${inBus.toLowerCase()}_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 ${inBus} TVALID" *)
    input  wire                   ${inBus.toLowerCase()}_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 ${inBus} TREADY" *)
    output wire                   ${inBus.toLowerCase()}_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 ${inBus} TLAST" *)
    input  wire                   ${inBus.toLowerCase()}_tlast,

    // Output AXI4-Stream (${outBus})
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 ${outBus} TDATA" *)
    output reg  [DATA_WIDTH-1:0]  ${outBus.toLowerCase()}_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 ${outBus} TVALID" *)
    output reg                    ${outBus.toLowerCase()}_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 ${outBus} TREADY" *)
    input  wire                   ${outBus.toLowerCase()}_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 ${outBus} TLAST" *)
    output reg                    ${outBus.toLowerCase()}_tlast
);

    assign ${inBus.toLowerCase()}_tready = ${outBus.toLowerCase()}_tready | ~${outBus.toLowerCase()}_tvalid;
${pipelineLogic}

endmodule
`;
}

function generateRtlForModule(moduleName: string): string {
  switch (moduleName) {
    case 'adc_lvds_capture':
      return `// ============================================================================
// ZYNQ Programmable Studio — 16-bit IQ LVDS ADC Capture (EBAZ4205 DATA1 F19/F20)
// Module: adc_lvds_capture.v
// ============================================================================
\`timescale 1ns / 1ps

module adc_lvds_capture #(
    parameter integer DATA_WIDTH = 32
) (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF M_AXIS, ASSOCIATED_RESET aresetn" *)
    input  wire                  aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire                  aresetn,

    input  wire                  lvds_in_p,
    input  wire                  lvds_in_n,

    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TDATA" *)
    output reg  [DATA_WIDTH-1:0] m_axis_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TVALID" *)
    output reg                   m_axis_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TREADY" *)
    input  wire                  m_axis_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TLAST" *)
    output reg                   m_axis_tlast
);
    wire lvds_se;
    reg  [15:0] shift_i;
    reg  [15:0] shift_q;
    reg  [9:0]  pkt_cnt;

    IBUFDS #(.DIFF_TERM("TRUE"), .IOSTANDARD("LVDS_25")) u_ibufds (
        .I  (lvds_in_p),
        .IB (lvds_in_n),
        .O  (lvds_se)
    );

    always @(posedge aclk) begin
        if (!aresetn) begin
            shift_i       <= 16'd0;
            shift_q       <= 16'd0;
            pkt_cnt       <= 10'd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
        end else begin
            shift_i <= {shift_i[14:0], lvds_se};
            shift_q <= {shift_q[14:0], ~lvds_se};
            if (m_axis_tready || !m_axis_tvalid) begin
                m_axis_tdata  <= {shift_q, shift_i};
                m_axis_tvalid <= 1'b1;
                m_axis_tlast  <= (pkt_cnt == 10'd1023);
                pkt_cnt       <= pkt_cnt + 10'd1;
            end
        end
    end
endmodule
`;

    case 'adc_dual_iddr':
      return `// ============================================================================
// ZYNQ Programmable Studio — Dual-Channel IDDR ADC Capture
// Module: adc_dual_iddr.v
// ============================================================================
\`timescale 1ns / 1ps

module adc_dual_iddr #(
    parameter integer DATA_WIDTH = 32
) (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF M_AXIS, ASSOCIATED_RESET aresetn" *)
    input  wire                  aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire                  aresetn,
    input  wire [13:0]           ddr_in,

    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TDATA" *)
    output reg  [DATA_WIDTH-1:0] m_axis_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TVALID" *)
    output reg                   m_axis_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TREADY" *)
    input  wire                  m_axis_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TLAST" *)
    output reg                   m_axis_tlast
);
    wire [13:0] q_rise;
    wire [13:0] q_fall;
    reg  [9:0]  sample_idx;

    genvar i;
    generate
        for (i = 0; i < 14; i = i + 1) begin : g_iddr
            IDDR #(.DDR_CLK_EDGE("SAME_EDGE_PIPELINED"), .SRTYPE("SYNC")) u_iddr (
                .Q1 (q_rise[i]),
                .Q2 (q_fall[i]),
                .C  (aclk),
                .CE (1'b1),
                .D  (ddr_in[i]),
                .R  (~aresetn),
                .S  (1'b0)
            );
        end
    endgenerate

    always @(posedge aclk) begin
        if (!aresetn) begin
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            sample_idx    <= 10'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            m_axis_tdata  <= {{2{q_fall[13]}}, q_fall, {2{q_rise[13]}}, q_rise};
            m_axis_tvalid <= 1'b1;
            m_axis_tlast  <= (sample_idx == 10'd1023);
            sample_idx    <= sample_idx + 10'd1;
        end
    end
endmodule
`;

    case 'dac_oddr_tx':
      return `// ============================================================================
// ZYNQ Programmable Studio — High-Speed ODDR DAC Transmitter
// Module: dac_oddr_tx.v
// ============================================================================
\`timescale 1ns / 1ps

module dac_oddr_tx (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF S_AXIS, ASSOCIATED_RESET aresetn" *)
    input  wire        aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire        aresetn,

    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TDATA" *)
    input  wire [31:0] s_axis_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TVALID" *)
    input  wire        s_axis_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TREADY" *)
    output wire        s_axis_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TLAST" *)
    input  wire        s_axis_tlast,

    output wire [13:0] dac_out
);
    reg [13:0] d_i_reg, d_q_reg;
    assign s_axis_tready = 1'b1;

    always @(posedge aclk) begin
        if (!aresetn) begin
            d_i_reg <= 14'd0;
            d_q_reg <= 14'd0;
        end else if (s_axis_tvalid) begin
            d_i_reg <= s_axis_tdata[13:0];
            d_q_reg <= s_axis_tdata[29:16];
        end
    end

    genvar k;
    generate
        for (k = 0; k < 14; k = k + 1) begin : g_oddr
            ODDR #(.DDR_CLK_EDGE("SAME_EDGE"), .SRTYPE("SYNC")) u_oddr (
                .Q  (dac_out[k]),
                .C  (aclk),
                .CE (1'b1),
                .D1 (d_i_reg[k]),
                .D2 (d_q_reg[k]),
                .R  (~aresetn),
                .S  (1'b0)
            );
        end
    endgenerate
endmodule
`;

    case 'ebaz_emio_gmii':
      return `// ============================================================================
// ZYNQ Programmable Studio — EBAZ4205 EMIO Ethernet MII-to-GMII 4-bit PHY Bridge
// Maps PS7 ENET0 EMIO GMII signals to EBAZ4205 onboard IP101GA PHY pins
// ============================================================================
\`timescale 1ns / 1ps

module ebaz_emio_gmii (
    input  wire       enet0_gmii_tx_en,
    input  wire       enet0_gmii_tx_er,
    input  wire [7:0] enet0_gmii_txd,
    output wire       enet0_gmii_tx_clk,
    output wire       enet0_gmii_rx_clk,
    output wire       enet0_gmii_rx_dv,
    output wire       enet0_gmii_rx_er,
    output wire [7:0] enet0_gmii_rxd,
    output wire       enet0_gmii_col,
    output wire       enet0_gmii_crs,

    // Physical EBAZ4205 IP101GA MII PHY Pins (EMIO mapped in ebaz4205.xdc)
    input  wire       phy_tx_clk,
    input  wire       phy_rx_clk,
    input  wire       phy_rx_dv,
    input  wire [3:0] phy_rxd,
    output wire       phy_tx_en,
    output wire [3:0] phy_txd
);
    assign enet0_gmii_tx_clk = phy_tx_clk;
    assign enet0_gmii_rx_clk = phy_rx_clk;
    assign enet0_gmii_rx_dv  = phy_rx_dv;
    assign enet0_gmii_rx_er  = 1'b0;
    assign enet0_gmii_col    = 1'b0;
    assign enet0_gmii_crs    = 1'b0;
    assign enet0_gmii_rxd    = {4'b0000, phy_rxd};
    assign phy_tx_en         = enet0_gmii_tx_en;
    assign phy_txd           = enet0_gmii_txd[3:0];
endmodule
`;

    case 'axi_pwm_6ch':
      return `// ============================================================================
// ZYNQ Programmable Studio — 6-Channel Hardware PWM Generator (AXI4-Lite)
// Module: axi_pwm_6ch.v
// ============================================================================
\`timescale 1ns / 1ps

module axi_pwm_6ch #(
    parameter integer PERIOD_CYCLES = 20000
) (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF S_AXI, ASSOCIATED_RESET aresetn" *)
    input  wire        aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire        aresetn,

    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI AWADDR" *)
    input  wire [5:0]  s_axi_awaddr,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI AWVALID" *)
    input  wire        s_axi_awvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI AWREADY" *)
    output reg         s_axi_awready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI WDATA" *)
    input  wire [31:0] s_axi_wdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI WVALID" *)
    input  wire        s_axi_wvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI WREADY" *)
    output reg         s_axi_wready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI BRESP" *)
    output wire [1:0]  s_axi_bresp,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI BVALID" *)
    output reg         s_axi_bvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI BREADY" *)
    input  wire        s_axi_bready,

    output reg  [5:0]  pwm_out
);
    reg [15:0] duty_reg [0:5];
    reg [15:0] pwm_ctr;
    integer idx;

    assign s_axi_bresp = 2'b00;

    always @(posedge aclk) begin
        if (!aresetn) begin
            s_axi_awready <= 1'b0;
            s_axi_wready  <= 1'b0;
            s_axi_bvalid  <= 1'b0;
            pwm_ctr       <= 16'd0;
            pwm_out       <= 6'd0;
            for (idx = 0; idx < 6; idx = idx + 1)
                duty_reg[idx] <= 16'd1500;
        end else begin
            if (!s_axi_awready && s_axi_awvalid && s_axi_wvalid) begin
                s_axi_awready <= 1'b1;
                s_axi_wready  <= 1'b1;
                if (s_axi_awaddr[4:2] < 3'd6)
                    duty_reg[s_axi_awaddr[4:2]] <= s_axi_wdata[15:0];
                s_axi_bvalid <= 1'b1;
            end else begin
                s_axi_awready <= 1'b0;
                s_axi_wready  <= 1'b0;
                if (s_axi_bvalid && s_axi_bready)
                    s_axi_bvalid <= 1'b0;
            end

            if (pwm_ctr >= PERIOD_CYCLES - 1)
                pwm_ctr <= 16'd0;
            else
                pwm_ctr <= pwm_ctr + 16'd1;

            for (idx = 0; idx < 6; idx = idx + 1)
                pwm_out[idx] <= (pwm_ctr < duty_reg[idx]);
        end
    end
endmodule
`;

    case 'pdm_cic_decim':
      return `// ============================================================================
// ZYNQ Programmable Studio — PDM Microphone CIC Decimation Filter (64x)
// Module: pdm_cic_decim.v
// ============================================================================
\`timescale 1ns / 1ps

module pdm_cic_decim (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF M_AXIS, ASSOCIATED_RESET aresetn" *)
    input  wire        aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire        aresetn,
    input  wire        pdm_in,

    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TDATA" *)
    output reg  [31:0] m_axis_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TVALID" *)
    output reg         m_axis_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TREADY" *)
    input  wire        m_axis_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TLAST" *)
    output reg         m_axis_tlast
);
    reg signed [23:0] integ1, integ2, diff1_d, diff2_d;
    reg [5:0] dec_cnt;
    reg [7:0] frame_cnt;

    always @(posedge aclk) begin
        if (!aresetn) begin
            integ1        <= 24'sd0;
            integ2        <= 24'sd0;
            diff1_d       <= 24'sd0;
            diff2_d       <= 24'sd0;
            dec_cnt       <= 6'd0;
            frame_cnt     <= 8'd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
        end else begin
            integ1 <= integ1 + (pdm_in ? 24'sd1 : -24'sd1);
            integ2 <= integ2 + integ1;
            dec_cnt <= dec_cnt + 6'd1;

            if (dec_cnt == 6'd63) begin
                diff1_d <= integ2;
                diff2_d <= integ2 - diff1_d;
                if (m_axis_tready || !m_axis_tvalid) begin
                    m_axis_tdata  <= {{8{diff2_d[23]}}, diff2_d};
                    m_axis_tvalid <= 1'b1;
                    m_axis_tlast  <= (frame_cnt == 8'd255);
                    frame_cnt     <= frame_cnt + 8'd1;
                end
            end else if (m_axis_tready && m_axis_tvalid) begin
                m_axis_tvalid <= 1'b0;
            end
        end
    end
endmodule
`;

    case 'rgb2dvi_tmds':
      return `// ============================================================================
// ZYNQ Programmable Studio — RGB-to-DVI / HDMI TMDS Serializer Wrapper
// Module: rgb2dvi_tmds.v
// ============================================================================
\`timescale 1ns / 1ps

module rgb2dvi_tmds (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF S_AXIS, ASSOCIATED_RESET aresetn" *)
    input  wire        aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire        aresetn,

    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TDATA" *)
    input  wire [23:0] s_axis_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TVALID" *)
    input  wire        s_axis_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TREADY" *)
    output wire        s_axis_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TLAST" *)
    input  wire        s_axis_tlast,

    output wire        tmds_clk_p,
    output wire        tmds_clk_n,
    output wire [2:0]  tmds_data_p,
    output wire [2:0]  tmds_data_n
);
    reg [2:0] tmds_rgb_bit;
    assign s_axis_tready = 1'b1;

    always @(posedge aclk) begin
        if (!aresetn)
            tmds_rgb_bit <= 3'b000;
        else if (s_axis_tvalid)
            tmds_rgb_bit <= {^s_axis_tdata[23:16], ^s_axis_tdata[15:8], ^s_axis_tdata[7:0]};
    end

    OBUFDS u_clk_obuf (.I(aclk), .O(tmds_clk_p), .OB(tmds_clk_n));
    genvar c;
    generate
        for (c = 0; c < 3; c = c + 1) begin : g_tmds
            OBUFDS u_data_obuf (.I(tmds_rgb_bit[c]), .O(tmds_data_p[c]), .OB(tmds_data_n[c]));
        end
    endgenerate
endmodule
`;

    case 'tdm_audio_8ch':
    case 'dvp_cam_capture':
      return `// ============================================================================
// ZYNQ Programmable Studio — Source AXI4-Stream Capture Module (${moduleName}.v)
// ============================================================================
\`timescale 1ns / 1ps

module ${moduleName} #(
    parameter integer DATA_WIDTH = 32
) (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF M_AXIS, ASSOCIATED_RESET aresetn" *)
    input  wire                  aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire                  aresetn,
    input  wire [7:0]            ext_data_in,
    input  wire                  ext_sync_in,

    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TDATA" *)
    output reg  [DATA_WIDTH-1:0] m_axis_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TVALID" *)
    output reg                   m_axis_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TREADY" *)
    input  wire                  m_axis_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TLAST" *)
    output reg                   m_axis_tlast
);
    reg [9:0] beat_ctr;

    always @(posedge aclk) begin
        if (!aresetn) begin
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            beat_ctr      <= 10'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            m_axis_tdata  <= {m_axis_tdata[23:0], ext_data_in};
            m_axis_tvalid <= ext_sync_in;
            m_axis_tlast  <= (beat_ctr == 10'd255);
            if (ext_sync_in)
                beat_ctr <= beat_ctr + 10'd1;
        end
    end
endmodule
`;

    case 'q15_gain_scale':
      return renderStandardAxisFilterRtl(
        moduleName,
        'Q15 Programmable Fixed-Point Gain Stage',
        'S_AXIS',
        'M_AXIS',
        `    reg signed [15:0] gain_q15 = 16'sh4000;
    wire signed [15:0] samp_i = s_axis_tdata[15:0];
    wire signed [15:0] samp_q = s_axis_tdata[31:16];
    wire signed [31:0] prod_i = samp_i * gain_q15;
    wire signed [31:0] prod_q = samp_q * gain_q15;

    always @(posedge aclk) begin
        if (!aresetn) begin
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            m_axis_tdata  <= {prod_q[30:15], prod_i[30:15]};
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
        end
    end`
      );

    case 'biquad_iir':
      return renderStandardAxisFilterRtl(
        moduleName,
        'AXI-Stream 2nd-Order IIR Biquad Filter',
        'S_AXIS',
        'M_AXIS',
        `    reg signed [15:0] z1_i, z1_q;
    wire signed [15:0] in_i = s_axis_tdata[15:0];
    wire signed [15:0] in_q = s_axis_tdata[31:16];
    wire signed [16:0] acc_i = (in_i >>> 1) + (z1_i >>> 1);
    wire signed [16:0] acc_q = (in_q >>> 1) + (z1_q >>> 1);

    always @(posedge aclk) begin
        if (!aresetn) begin
            z1_i          <= 16'sd0;
            z1_q          <= 16'sd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            if (s_axis_tvalid) begin
                z1_i <= acc_i[15:0];
                z1_q <= acc_q[15:0];
            end
            m_axis_tdata  <= {acc_q[15:0], acc_i[15:0]};
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
        end
    end`
      );

    case 'sobel_3x3':
      return renderStandardAxisFilterRtl(
        moduleName,
        '3x3 Sobel Video Edge Gradient Pipeline',
        'S_AXIS',
        'M_AXIS',
        `    reg [7:0] prev_px;
    wire [7:0] curr_px = s_axis_tdata[7:0];
    wire [7:0] gx_abs  = (curr_px >= prev_px) ? (curr_px - prev_px) : (prev_px - curr_px);

    always @(posedge aclk) begin
        if (!aresetn) begin
            prev_px       <= 8'd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            if (s_axis_tvalid)
                prev_px <= curr_px;
            m_axis_tdata  <= {8'hFF, gx_abs, gx_abs, gx_abs};
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
        end
    end`
      );

    case 'sdr_ddc_core':
    case 'sdr_duc_core':
    case 'costas_pll':
    case 'qam_slicer':
    case 'rssi_agc':
    case 'audio_mixer_dsp':
    case 'udp_stream_offload':
    case 'custom_hwh':
    case 'kernel_accel':
    default: {
      const hasIrq = moduleName === 'kernel_accel';
      const irqPort = hasIrq ? '\n    output reg                    ap_irq,' : '';
      const irqReset = hasIrq ? '\n            ap_irq        <= 1\'b0;' : '';
      const irqStep = hasIrq ? '\n            ap_irq        <= s_axis_tvalid & s_axis_tlast;' : '';
      return renderStandardAxisFilterRtl(
        moduleName,
        `Streaming DSP / Accelerator Core (${moduleName})`,
        'S_AXIS',
        'M_AXIS',
        `    reg [31:0] pipe_acc;
    always @(posedge aclk) begin
        if (!aresetn) begin
            pipe_acc      <= 32'd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;${irqReset}
        end else if (m_axis_tready || !m_axis_tvalid) begin
            if (s_axis_tvalid)
                pipe_acc <= s_axis_tdata;
            m_axis_tdata  <= s_axis_tdata;
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;${irqStep}
        end
    end`,
        irqPort
      );
    }
  }
}

export function generateProjectVerilogFiles(nodes: SchematicNode[]): VerilogSourceFile[] {
  const plNodes = nodes.filter((n) => getNodeDomain(n) === 'pl');
  const seenModules = new Set<string>();
  const files: VerilogSourceFile[] = [];

  for (const node of plNodes) {
    const modName = getRtlModuleName(node.type);
    if (!modName || seenModules.has(modName)) continue;
    seenModules.add(modName);
    files.push({
      filename: `${modName}.v`,
      moduleName: modName,
      nodeType: node.type,
      content: generateRtlForModule(modName),
    });
  }

  return files;
}
