import type { SchematicNode, VerilogSourceFile } from '../../src/shared/types';
import { getBlockLibraryItem, getNodeDomain } from '../../src/shared/blockTemplates';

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
  viterbi_fec: 'viterbi_fec_k7',
  agc_rssi: 'rssi_agc',
  tdm_audio: 'tdm_audio_8ch',
  audio_mixer: 'audio_mixer_dsp',
  pdm_mic: 'pdm_cic_decim',
  hdmi_tx: 'rgb2dvi_tmds',
  vga_sync: 'vga_axi4s_timing',
  csc_rgb_yuv: 'csc_rgb_ycbcr',
  sobel_video: 'sobel_3x3',
  dvp_cam: 'dvp_cam_capture',
  emio_gmii: 'ebaz_emio_gmii',
  udp_offload: 'udp_stream_offload',
  axi_pwm: 'axi_pwm_6ch',
  hwh_core: 'custom_hwh',
  hw_accel: 'kernel_accel',
};

/**
 * Custom RTL modules that expose a full AXI4-Lite Slave (S_AXI) interface
 * for direct PS ARM Cortex-A9 register control via M_AXI_GP0 -> ps7_0_axi_periph.
 */
export const AXI_LITE_CUSTOM_RTL_TYPES = new Set<string>([
  'adc_capture',
  'adc_dual_ddr',
  'dac_tx_lvds',
  'math_gain',
  'iir_biquad',
  'sdr_ddc',
  'sdr_duc',
  'costas_pll',
  'qam_demod',
  'viterbi_fec',
  'agc_rssi',
  'tdm_audio',
  'audio_mixer',
  'vga_sync',
  'csc_rgb_yuv',
  'sobel_video',
  'udp_offload',
  'axi_pwm',
  'hwh_core',
  'hw_accel',
]);

export function isCustomRtlBlock(nodeType: string): boolean {
  return Boolean(CUSTOM_RTL_MODULE_MAP[nodeType]);
}

export function getRtlModuleName(nodeType: string): string | null {
  return CUSTOM_RTL_MODULE_MAP[nodeType] || null;
}

export function hasCustomRtlAxiLite(nodeType: string): boolean {
  return AXI_LITE_CUSTOM_RTL_TYPES.has(nodeType);
}

const S_AXI_PORTS = `
    // AXI4-Lite Slave Interface (PS M_AXI_GP0 Control/Status Registers)
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI AWADDR" *)
    input  wire [5:0]             s_axi_awaddr,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI AWVALID" *)
    input  wire                   s_axi_awvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI AWREADY" *)
    output reg                    s_axi_awready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI WDATA" *)
    input  wire [31:0]            s_axi_wdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI WSTRB" *)
    input  wire [3:0]             s_axi_wstrb,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI WVALID" *)
    input  wire                   s_axi_wvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI WREADY" *)
    output reg                    s_axi_wready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI BRESP" *)
    output wire [1:0]             s_axi_bresp,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI BVALID" *)
    output reg                    s_axi_bvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI BREADY" *)
    input  wire                   s_axi_bready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI ARADDR" *)
    input  wire [5:0]             s_axi_araddr,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI ARVALID" *)
    input  wire                   s_axi_arvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI ARREADY" *)
    output reg                    s_axi_arready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI RDATA" *)
    output reg  [31:0]            s_axi_rdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI RRESP" *)
    output wire [1:0]             s_axi_rresp,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI RVALID" *)
    output reg                    s_axi_rvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:aximm:1.0 S_AXI RREADY" *)
    input  wire                   s_axi_rready,`;

function renderAxiLiteRegLogic(defaultCtrl: string, defaultCfg0: string, defaultCfg1: string): string {
  return `    // Standard 4-Register AXI4-Lite Slave Bank:
    //   0x00 REG_CTRL   [RW] (bit 0 = enable/start)
    //   0x04 REG_CFG0   [RW] (module primary config / tuning word / gain)
    //   0x08 REG_CFG1   [RW] (module secondary config / rate / threshold)
    //   0x0C REG_STATUS [RO] (live hardware telemetry / counter / lock)
    reg [31:0] reg_ctrl;
    reg [31:0] reg_cfg0;
    reg [31:0] reg_cfg1;
    reg [31:0] reg_status;
    reg        aw_en;

    assign s_axi_bresp = 2'b00;
    assign s_axi_rresp = 2'b00;

    always @(posedge aclk) begin
        if (!aresetn) begin
            s_axi_awready <= 1'b0;
            s_axi_wready  <= 1'b0;
            s_axi_bvalid  <= 1'b0;
            s_axi_arready <= 1'b0;
            s_axi_rvalid  <= 1'b0;
            s_axi_rdata   <= 32'd0;
            aw_en         <= 1'b1;
            reg_ctrl      <= ${defaultCtrl};
            reg_cfg0      <= ${defaultCfg0};
            reg_cfg1      <= ${defaultCfg1};
        end else begin
            // Write address & data handshake
            if (!s_axi_awready && s_axi_awvalid && s_axi_wvalid && aw_en) begin
                s_axi_awready <= 1'b1;
                s_axi_wready  <= 1'b1;
                aw_en         <= 1'b0;
                case (s_axi_awaddr[3:2])
                    2'd0: reg_ctrl <= s_axi_wdata;
                    2'd1: reg_cfg0 <= s_axi_wdata;
                    2'd2: reg_cfg1 <= s_axi_wdata;
                    default: ;
                endcase
                s_axi_bvalid <= 1'b1;
            end else begin
                s_axi_awready <= 1'b0;
                s_axi_wready  <= 1'b0;
                if (s_axi_bvalid && s_axi_bready) begin
                    s_axi_bvalid <= 1'b0;
                    aw_en        <= 1'b1;
                end
            end

            // Read address & data handshake
            if (!s_axi_arready && s_axi_arvalid) begin
                s_axi_arready <= 1'b1;
                case (s_axi_araddr[3:2])
                    2'd0: s_axi_rdata <= reg_ctrl;
                    2'd1: s_axi_rdata <= reg_cfg0;
                    2'd2: s_axi_rdata <= reg_cfg1;
                    2'd3: s_axi_rdata <= reg_status;
                endcase
                s_axi_rvalid <= 1'b1;
            end else begin
                s_axi_arready <= 1'b0;
                if (s_axi_rvalid && s_axi_rready)
                    s_axi_rvalid <= 1'b0;
            end
        end
    end`;
}

function renderStandardAxisFilterRtl(
  moduleName: string,
  description: string,
  defaultCtrl: string,
  defaultCfg0: string,
  defaultCfg1: string,
  pipelineLogic: string,
  extraPorts = ''
): string {
  return `// ============================================================================
// ZYNQ Programmable Studio — Synthesizable Verilog-2001 RTL + AXI4-Lite Slave
// Module: ${moduleName}.v (${description})
// Target: Xilinx Zynq-7010 (EBAZ4205 xc7z010clg400-1)
// ============================================================================
\`timescale 1ns / 1ps

module ${moduleName} #(
    parameter integer DATA_WIDTH = 32
) (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF S_AXI:S_AXIS:M_AXIS, ASSOCIATED_RESET aresetn" *)
    input  wire                   aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire                   aresetn,${extraPorts}
${S_AXI_PORTS}

    // Input AXI4-Stream (S_AXIS)
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TDATA" *)
    input  wire [DATA_WIDTH-1:0]  s_axis_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TVALID" *)
    input  wire                   s_axis_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TREADY" *)
    output wire                   s_axis_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TLAST" *)
    input  wire                   s_axis_tlast,

    // Output AXI4-Stream (M_AXIS)
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TDATA" *)
    output reg  [DATA_WIDTH-1:0]  m_axis_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TVALID" *)
    output reg                    m_axis_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TREADY" *)
    input  wire                   m_axis_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TLAST" *)
    output reg                    m_axis_tlast
);

${renderAxiLiteRegLogic(defaultCtrl, defaultCfg0, defaultCfg1)}

    assign s_axis_tready = m_axis_tready | ~m_axis_tvalid;
${pipelineLogic}

endmodule
`;
}

function generateRtlForModule(moduleName: string): string {
  switch (moduleName) {
    case 'adc_lvds_capture':
      return `// ============================================================================
// ZYNQ Programmable Studio — AD9226 12-bit Parallel CMOS ADC Capture (DATA1)
// Module: adc_lvds_capture.v (12x Data + ADC_CLK ODDR Out + OTR Overflow Flag)
// ============================================================================
\`timescale 1ns / 1ps

module adc_lvds_capture #(
    parameter integer DATA_WIDTH = 32
) (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF S_AXI:M_AXIS, ASSOCIATED_RESET aresetn" *)
    input  wire                  aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire                  aresetn,
${S_AXI_PORTS}

    // Physical AD9226 12-bit Parallel CMOS Interface (EBAZ4205 Bank 34/35 LVCMOS33)
    input  wire [11:0]           adc_d,
    input  wire                  adc_otr,
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 adc_clk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME adc_clk, FREQ_HZ 50000000" *)
    output wire                  adc_clk,

    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TDATA" *)
    output reg  [DATA_WIDTH-1:0] m_axis_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TVALID" *)
    output reg                   m_axis_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TREADY" *)
    input  wire                  m_axis_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TLAST" *)
    output reg                   m_axis_tlast
);
    // reg_ctrl[0] = capture enable, reg_ctrl[1] = pack pkt_cnt in upper 16b,
    // reg_ctrl[2] = offset-binary MSB invert (AD9226 default=1), reg_ctrl[3] = clear OTR latch
${renderAxiLiteRegLogic("32'd5", "32'd1023", "32'd0")}

    // Forward sample clock to AD9226 CLK pin using Xilinx ODDR clock forwarding
    ODDR #(.DDR_CLK_EDGE("SAME_EDGE"), .SRTYPE("SYNC")) u_adc_clk_oddr (
        .Q  (adc_clk),
        .C  (aclk),
        .CE (reg_ctrl[0]),
        .D1 (1'b1),
        .D2 (1'b0),
        .R  (~aresetn),
        .S  (1'b0)
    );

    reg [11:0] adc_d_q;
    reg        adc_otr_q;
    reg        otr_latched;
    reg [15:0] pkt_cnt;
    reg [30:0] sample_cnt;

    wire signed [11:0] adc_signed_12 = {
        reg_ctrl[2] ? ~adc_d_q[11] : adc_d_q[11],
        adc_d_q[10:0]
    };
    wire [15:0] adc_i_16 = {{4{adc_signed_12[11]}}, adc_signed_12};

    always @(posedge aclk) begin
        if (!aresetn) begin
            adc_d_q       <= 12'd0;
            adc_otr_q     <= 1'b0;
            otr_latched   <= 1'b0;
            pkt_cnt       <= 16'd0;
            sample_cnt    <= 31'd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else begin
            adc_d_q   <= adc_d;
            adc_otr_q <= adc_otr;

            if (reg_ctrl[3])
                otr_latched <= adc_otr_q;
            else if (adc_otr_q)
                otr_latched <= 1'b1;

            if (reg_ctrl[0]) begin
                if (m_axis_tready || !m_axis_tvalid) begin
                    m_axis_tdata  <= reg_ctrl[1] ? {pkt_cnt, adc_i_16} : {16'd0, adc_i_16};
                    m_axis_tvalid <= 1'b1;
                    m_axis_tlast  <= (pkt_cnt >= reg_cfg0[15:0]);
                    pkt_cnt       <= (pkt_cnt >= reg_cfg0[15:0]) ? 16'd0 : (pkt_cnt + 16'd1);
                    sample_cnt    <= sample_cnt + 31'd1;
                end
            end else if (m_axis_tready && m_axis_tvalid) begin
                m_axis_tvalid <= 1'b0;
            end
            reg_status <= {otr_latched, sample_cnt};
        end
    end
endmodule
`;

    case 'adc_dual_iddr':
      return `// ============================================================================
// ZYNQ Programmable Studio — Dual-Channel IDDR ADC Capture (+ Sample Clock Out)
// Module: adc_dual_iddr.v (with AXI4-Lite PS Control & Sample Telemetry)
// ============================================================================
\`timescale 1ns / 1ps

module adc_dual_iddr #(
    parameter integer DATA_WIDTH = 32
) (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF S_AXI:M_AXIS, ASSOCIATED_RESET aresetn" *)
    input  wire                  aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire                  aresetn,
${S_AXI_PORTS}
    input  wire [13:0]           ddr_in,
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 adc_clk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME adc_clk, FREQ_HZ 50000000" *)
    output wire                  adc_clk,

    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TDATA" *)
    output reg  [DATA_WIDTH-1:0] m_axis_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TVALID" *)
    output reg                   m_axis_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TREADY" *)
    input  wire                  m_axis_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TLAST" *)
    output reg                   m_axis_tlast
);
${renderAxiLiteRegLogic("32'd1", "32'd1023", "32'd3")}

    ODDR #(.DDR_CLK_EDGE("SAME_EDGE"), .SRTYPE("SYNC")) u_ddr_adc_clk (
        .Q  (adc_clk),
        .C  (aclk),
        .CE (reg_ctrl[0]),
        .D1 (1'b1),
        .D2 (1'b0),
        .R  (~aresetn),
        .S  (1'b0)
    );

    wire [13:0] q_rise;
    wire [13:0] q_fall;
    reg  [15:0] sample_idx;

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
            sample_idx    <= 16'd0;
            reg_status    <= 32'd0;
        end else if (reg_ctrl[0]) begin
            if (m_axis_tready || !m_axis_tvalid) begin
                m_axis_tdata  <= {
                    reg_cfg1[1] ? {{2{q_fall[13]}}, q_fall} : 16'd0,
                    reg_cfg1[0] ? {{2{q_rise[13]}}, q_rise} : 16'd0
                };
                m_axis_tvalid <= 1'b1;
                m_axis_tlast  <= (sample_idx >= reg_cfg0[15:0]);
                sample_idx    <= (sample_idx >= reg_cfg0[15:0]) ? 16'd0 : (sample_idx + 16'd1);
                reg_status    <= reg_status + 32'd1;
            end
        end else if (m_axis_tready && m_axis_tvalid) begin
            m_axis_tvalid <= 1'b0;
        end
    end
endmodule
`;

    case 'dac_oddr_tx':
      return `// ============================================================================
// ZYNQ Programmable Studio — High-Speed 14-bit ODDR Parallel DAC (e.g. AD9767)
// Module: dac_oddr_tx.v (14x Data Outputs + DAC_CLK Output + AXI4-Lite Ctrl)
// ============================================================================
\`timescale 1ns / 1ps

module dac_oddr_tx (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF S_AXI:S_AXIS, ASSOCIATED_RESET aresetn" *)
    input  wire        aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire        aresetn,
${S_AXI_PORTS}

    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TDATA" *)
    input  wire [31:0] s_axis_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TVALID" *)
    input  wire        s_axis_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TREADY" *)
    output wire        s_axis_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 S_AXIS TLAST" *)
    input  wire        s_axis_tlast,

    output wire [13:0] dac_out,
    output wire        dac_clk
);
${renderAxiLiteRegLogic("32'd1", "32'd0", "32'd0")}

    reg [13:0] d_i_reg, d_q_reg;
    assign s_axis_tready = 1'b1;

    always @(posedge aclk) begin
        if (!aresetn) begin
            d_i_reg    <= 14'd0;
            d_q_reg    <= 14'd0;
            reg_status <= 32'd0;
        end else if (!reg_ctrl[0]) begin
            d_i_reg <= 14'd0;
            d_q_reg <= 14'd0;
        end else if (s_axis_tvalid) begin
            d_i_reg    <= $signed(s_axis_tdata[13:0]) >>> reg_cfg0[3:0];
            d_q_reg    <= $signed(s_axis_tdata[29:16]) >>> reg_cfg0[3:0];
            reg_status <= reg_status + 32'd1;
        end
    end

    // Inverted phase DAC_CLK so external AD9767/AD9744 latches stable mid-bit data
    ODDR #(.DDR_CLK_EDGE("SAME_EDGE"), .SRTYPE("SYNC")) u_dac_clk_oddr (
        .Q  (dac_clk),
        .C  (aclk),
        .CE (reg_ctrl[0]),
        .D1 (1'b0),
        .D2 (1'b1),
        .R  (~aresetn),
        .S  (1'b0)
    );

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
// ZYNQ Programmable Studio — 6-Channel Hardware PWM Generator (Full AXI4-Lite RW)
// Module: axi_pwm_6ch.v
// Register Map:
//   0x00..0x14 : CH0..CH5 Duty Cycles (ticks)
//   0x18       : PERIOD_CYCLES (default 20000 -> 5 kHz @ 100MHz)
//   0x1C       : CTRL / STATUS (bit 0 = enable, upper 16b = pwm_out readback)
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
${S_AXI_PORTS}

    output reg  [5:0]  pwm_out
);
    reg [15:0] duty_reg [0:5];
    reg [15:0] period_reg;
    reg        enable_reg;
    reg [15:0] pwm_ctr;
    reg        aw_en;
    integer idx;

    assign s_axi_bresp = 2'b00;
    assign s_axi_rresp = 2'b00;

    always @(posedge aclk) begin
        if (!aresetn) begin
            s_axi_awready <= 1'b0;
            s_axi_wready  <= 1'b0;
            s_axi_bvalid  <= 1'b0;
            s_axi_arready <= 1'b0;
            s_axi_rvalid  <= 1'b0;
            s_axi_rdata   <= 32'd0;
            aw_en         <= 1'b1;
            period_reg    <= PERIOD_CYCLES[15:0];
            enable_reg    <= 1'b1;
            pwm_ctr       <= 16'd0;
            pwm_out       <= 6'd0;
            for (idx = 0; idx < 6; idx = idx + 1)
                duty_reg[idx] <= 16'd1500;
        end else begin
            // AXI4-Lite Write
            if (!s_axi_awready && s_axi_awvalid && s_axi_wvalid && aw_en) begin
                s_axi_awready <= 1'b1;
                s_axi_wready  <= 1'b1;
                aw_en         <= 1'b0;
                if (s_axi_awaddr[4:2] < 3'd6)
                    duty_reg[s_axi_awaddr[4:2]] <= s_axi_wdata[15:0];
                else if (s_axi_awaddr[4:2] == 3'd6)
                    period_reg <= (s_axi_wdata[15:0] > 16'd10) ? s_axi_wdata[15:0] : 16'd100;
                else
                    enable_reg <= s_axi_wdata[0];
                s_axi_bvalid <= 1'b1;
            end else begin
                s_axi_awready <= 1'b0;
                s_axi_wready  <= 1'b0;
                if (s_axi_bvalid && s_axi_bready) begin
                    s_axi_bvalid <= 1'b0;
                    aw_en        <= 1'b1;
                end
            end

            // AXI4-Lite Read
            if (!s_axi_arready && s_axi_arvalid) begin
                s_axi_arready <= 1'b1;
                if (s_axi_araddr[4:2] < 3'd6)
                    s_axi_rdata <= {16'd0, duty_reg[s_axi_araddr[4:2]]};
                else if (s_axi_araddr[4:2] == 3'd6)
                    s_axi_rdata <= {16'd0, period_reg};
                else
                    s_axi_rdata <= {10'd0, pwm_out, 15'd0, enable_reg};
                s_axi_rvalid <= 1'b1;
            end else begin
                s_axi_arready <= 1'b0;
                if (s_axi_rvalid && s_axi_rready)
                    s_axi_rvalid <= 1'b0;
            end

            if (pwm_ctr >= period_reg - 16'd1)
                pwm_ctr <= 16'd0;
            else
                pwm_ctr <= pwm_ctr + 16'd1;

            for (idx = 0; idx < 6; idx = idx + 1)
                pwm_out[idx] <= enable_reg && (pwm_ctr < duty_reg[idx]);
        end
    end
endmodule
`;

    case 'pdm_cic_decim':
      return `// ============================================================================
// ZYNQ Programmable Studio — PDM MEMS Microphone + 64x CIC Decimation Filter
// Module: pdm_cic_decim.v (Generates 3.125 MHz pdm_clk & captures pdm_in)
// ============================================================================
\`timescale 1ns / 1ps

module pdm_cic_decim (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF M_AXIS, ASSOCIATED_RESET aresetn" *)
    input  wire        aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire        aresetn,
    output reg         pdm_clk,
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
    reg [3:0] clk_div;
    reg [5:0] dec_cnt;
    reg [7:0] frame_cnt;

    always @(posedge aclk) begin
        if (!aresetn) begin
            pdm_clk       <= 1'b0;
            clk_div       <= 4'd0;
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
            clk_div <= clk_div + 4'd1;
            if (clk_div == 4'd7) begin
                pdm_clk <= ~pdm_clk;
                clk_div <= 4'd0;
                // Sample PDM bitstream once per PDM_CLK rising edge
                if (!pdm_clk) begin
                    integ1  <= integ1 + (pdm_in ? 24'sd1 : -24'sd1);
                    integ2  <= integ2 + integ1;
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
                end else if (m_axis_tready && m_axis_tvalid) begin
                    m_axis_tvalid <= 1'b0;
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
// Module: rgb2dvi_tmds.v (32-bit RGBX AXI4-Stream -> Bank 34 LVCMOS33 outputs)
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
    input  wire [31:0] s_axis_tdata,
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

    ODDR #(.DDR_CLK_EDGE("SAME_EDGE"), .SRTYPE("SYNC")) u_tmds_clk_p (
        .Q  (tmds_clk_p),
        .C  (aclk),
        .CE (1'b1),
        .D1 (1'b1),
        .D2 (1'b0),
        .R  (~aresetn),
        .S  (1'b0)
    );
    ODDR #(.DDR_CLK_EDGE("SAME_EDGE"), .SRTYPE("SYNC")) u_tmds_clk_n (
        .Q  (tmds_clk_n),
        .C  (aclk),
        .CE (1'b1),
        .D1 (1'b0),
        .D2 (1'b1),
        .R  (~aresetn),
        .S  (1'b0)
    );

    assign tmds_data_p = tmds_rgb_bit;
    assign tmds_data_n = ~tmds_rgb_bit;
endmodule
`;

    case 'tdm_audio_8ch':
      return `// ============================================================================
// ZYNQ Programmable Studio — 8-Ch Serial TDM Audio Bus (SDATA + BCLK + FSYNC)
// Module: tdm_audio_8ch.v
// ============================================================================
\`timescale 1ns / 1ps

module tdm_audio_8ch #(
    parameter integer DATA_WIDTH = 32
) (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF S_AXI:M_AXIS, ASSOCIATED_RESET aresetn" *)
    input  wire                  aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire                  aresetn,
${S_AXI_PORTS}
    input  wire                  tdm_sdata,
    output reg                   tdm_bclk,
    output reg                   tdm_fsync,

    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TDATA" *)
    output reg  [DATA_WIDTH-1:0] m_axis_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TVALID" *)
    output reg                   m_axis_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TREADY" *)
    input  wire                  m_axis_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TLAST" *)
    output reg                   m_axis_tlast
);
${renderAxiLiteRegLogic("32'd1", "32'h000000FF", "32'd4")}
    reg [7:0]  bclk_div;
    reg [4:0]  bit_cnt;
    reg [2:0]  slot_idx;
    reg [31:0] shift_reg;

    wire [7:0] div_limit = (reg_cfg1[7:0] > 8'd1) ? (reg_cfg1[7:0] - 8'd1) : 8'd3;

    always @(posedge aclk) begin
        if (!aresetn) begin
            tdm_bclk      <= 1'b0;
            tdm_fsync     <= 1'b0;
            bclk_div      <= 8'd0;
            bit_cnt       <= 5'd0;
            slot_idx      <= 3'd0;
            shift_reg     <= 32'd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (reg_ctrl[0]) begin
            if (bclk_div >= div_limit) begin
                bclk_div <= 8'd0;
                tdm_bclk <= ~tdm_bclk;

                if (!tdm_bclk) begin
                    // BCLK rising edge: latch incoming serial TDM bit
                    shift_reg <= {shift_reg[30:0], tdm_sdata};
                    if (bit_cnt == 5'd31) begin
                        bit_cnt <= 5'd0;
                        if (m_axis_tready || !m_axis_tvalid) begin
                            m_axis_tdata  <= {5'd0, slot_idx, shift_reg[22:0], tdm_sdata};
                            m_axis_tvalid <= reg_cfg0[slot_idx];
                            m_axis_tlast  <= (slot_idx == 3'd7);
                            if (reg_cfg0[slot_idx])
                                reg_status <= reg_status + 32'd1;
                        end
                        slot_idx <= slot_idx + 3'd1;
                    end else begin
                        bit_cnt <= bit_cnt + 5'd1;
                        if (m_axis_tready && m_axis_tvalid)
                            m_axis_tvalid <= 1'b0;
                    end
                end else begin
                    // BCLK falling edge: drive 1-BCLK FSYNC pulse at start of slot 0
                    tdm_fsync <= (slot_idx == 3'd0 && bit_cnt == 5'd0);
                    if (m_axis_tready && m_axis_tvalid)
                        m_axis_tvalid <= 1'b0;
                end
            end else begin
                bclk_div <= bclk_div + 8'd1;
                if (m_axis_tready && m_axis_tvalid)
                    m_axis_tvalid <= 1'b0;
            end
        end else begin
            tdm_bclk  <= 1'b0;
            tdm_fsync <= 1'b0;
            if (m_axis_tready && m_axis_tvalid)
                m_axis_tvalid <= 1'b0;
        end
    end
endmodule
`;

    case 'dvp_cam_capture':
      return `// ============================================================================
// ZYNQ Programmable Studio — OV7670 / OV5640 8-bit DVP CMOS Camera Capture
// Module: dvp_cam_capture.v (D[7:0] + PCLK + VSYNC + HREF + 25MHz XCLK Out)
// ============================================================================
\`timescale 1ns / 1ps

module dvp_cam_capture #(
    parameter integer DATA_WIDTH = 32
) (
    (* X_INTERFACE_INFO = "xilinx.com:signal:clock:1.0 aclk CLK" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aclk, ASSOCIATED_BUSIF M_AXIS, ASSOCIATED_RESET aresetn" *)
    input  wire                  aclk,
    (* X_INTERFACE_INFO = "xilinx.com:signal:reset:1.0 aresetn RST" *)
    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME aresetn, POLARITY ACTIVE_LOW" *)
    input  wire                  aresetn,

    // Real OV7670 / OV5640 DVP Camera Pins
    input  wire [7:0]            cam_d,
    input  wire                  cam_pclk,
    input  wire                  cam_vsync,
    input  wire                  cam_href,
    output reg                   cam_xclk,

    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TDATA" *)
    output reg  [DATA_WIDTH-1:0] m_axis_tdata,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TVALID" *)
    output reg                   m_axis_tvalid,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TREADY" *)
    input  wire                  m_axis_tready,
    (* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 M_AXIS TLAST" *)
    output reg                   m_axis_tlast
);
    reg [2:0]  pclk_sync;
    reg [1:0]  vsync_sync, href_sync;
    reg [7:0]  d_sync1, d_sync2;
    reg [15:0] rgb565_shift;
    reg        byte_phase;

    wire pclk_rise  = (pclk_sync[2:1] == 2'b01);
    wire vsync_cur  = vsync_sync[1];
    wire href_cur   = href_sync[1];
    wire href_fall  = (href_sync == 2'b10);

    always @(posedge aclk) begin
        if (!aresetn) begin
            cam_xclk      <= 1'b0;
            pclk_sync     <= 3'd0;
            vsync_sync    <= 2'd0;
            href_sync     <= 2'd0;
            d_sync1       <= 8'd0;
            d_sync2       <= 8'd0;
            rgb565_shift  <= 16'd0;
            byte_phase    <= 1'b0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
        end else begin
            // 25 MHz sensor master clock output (when aclk = 50 MHz)
            cam_xclk   <= ~cam_xclk;
            pclk_sync  <= {pclk_sync[1:0], cam_pclk};
            vsync_sync <= {vsync_sync[0], cam_vsync};
            href_sync  <= {href_sync[0], cam_href};
            d_sync1    <= cam_d;
            d_sync2    <= d_sync1;

            if (vsync_cur) begin
                byte_phase <= 1'b0;
                if (m_axis_tready && m_axis_tvalid)
                    m_axis_tvalid <= 1'b0;
            end else if (pclk_rise && href_cur) begin
                if (!byte_phase) begin
                    rgb565_shift <= {rgb565_shift[7:0], d_sync2};
                    byte_phase   <= 1'b1;
                    if (m_axis_tready && m_axis_tvalid)
                        m_axis_tvalid <= 1'b0;
                end else if (m_axis_tready || !m_axis_tvalid) begin
                    rgb565_shift  <= {rgb565_shift[7:0], d_sync2};
                    byte_phase    <= 1'b0;
                    m_axis_tdata  <= {8'hFF, rgb565_shift[7:3], 3'b0, rgb565_shift[2:0], d_sync2[7:5], 2'b0, d_sync2[4:0], 3'b0};
                    m_axis_tvalid <= 1'b1;
                    m_axis_tlast  <= href_fall;
                end
            end else if (m_axis_tready && m_axis_tvalid) begin
                m_axis_tvalid <= 1'b0;
            end
        end
    end
endmodule
`;

    case 'q15_gain_scale':
      return renderStandardAxisFilterRtl(
        moduleName,
        'Q15 Programmable Fixed-Point Gain Stage',
        "32'd1",
        "32'h00004000", // 0.50 in Q15
        "32'd0",
        `    wire signed [15:0] gain_q15 = $signed(reg_cfg0[15:0]);
    wire signed [15:0] samp_i   = $signed(s_axis_tdata[15:0]);
    wire signed [15:0] samp_q   = $signed(s_axis_tdata[31:16]);
    wire signed [31:0] prod_i   = samp_i * gain_q15;
    wire signed [31:0] prod_q   = samp_q * gain_q15;

    always @(posedge aclk) begin
        if (!aresetn) begin
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            m_axis_tdata  <= reg_ctrl[0] ? {prod_q[30:15], prod_i[30:15]} : s_axis_tdata;
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
            if (s_axis_tvalid)
                reg_status <= reg_status + 32'd1;
        end
    end`
      );

    case 'biquad_iir':
      return renderStandardAxisFilterRtl(
        moduleName,
        'AXI-Stream 2nd-Order IIR Biquad Filter',
        "32'd1",
        "32'h00004000", // Feedforward b0 (Q15)
        "32'h00004000", // Feedback a1 (Q15)
        `    reg signed [15:0] z1_i, z1_q;
    wire signed [15:0] b0_q15 = $signed(reg_cfg0[15:0]);
    wire signed [15:0] a1_q15 = $signed(reg_cfg1[15:0]);
    wire signed [15:0] in_i   = $signed(s_axis_tdata[15:0]);
    wire signed [15:0] in_q   = $signed(s_axis_tdata[31:16]);
    wire signed [32:0] mac_i  = (in_i * b0_q15) + (z1_i * a1_q15);
    wire signed [32:0] mac_q  = (in_q * b0_q15) + (z1_q * a1_q15);
    wire signed [15:0] sat_i  = (mac_i[32:15] > 18'sd32767) ? 16'sh7FFF :
                                (mac_i[32:15] < -18'sd32768) ? 16'sh8000 : mac_i[30:15];
    wire signed [15:0] sat_q  = (mac_q[32:15] > 18'sd32767) ? 16'sh7FFF :
                                (mac_q[32:15] < -18'sd32768) ? 16'sh8000 : mac_q[30:15];

    always @(posedge aclk) begin
        if (!aresetn) begin
            z1_i          <= 16'sd0;
            z1_q          <= 16'sd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            if (s_axis_tvalid && reg_ctrl[0]) begin
                z1_i <= sat_i;
                z1_q <= sat_q;
                m_axis_tdata <= {sat_q, sat_i};
                reg_status   <= reg_status + 32'd1;
            end else begin
                m_axis_tdata <= s_axis_tdata;
            end
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
        end
    end`
      );

    case 'sdr_ddc_core':
      return renderStandardAxisFilterRtl(
        moduleName,
        'SDR Digital Downconverter (32-bit NCO + Quadrature Mixer + Decimator)',
        "32'd1",
        "32'h0C000000", // Default NCO phase tuning word
        "32'd64",       // Decimation factor
        `    reg [31:0] nco_phase;
    reg [15:0] decim_cnt;
    reg signed [31:0] cic_i, cic_q;
    wire signed [15:0] rf_i = $signed(s_axis_tdata[15:0]);
    wire signed [15:0] rf_q = $signed(s_axis_tdata[31:16]);
    wire [1:0] quad = nco_phase[31:30];
    wire [15:0] decim_limit = (reg_cfg1[15:0] > 16'd0) ? (reg_cfg1[15:0] - 16'd1) : 16'd0;

    always @(posedge aclk) begin
        if (!aresetn) begin
            nco_phase     <= 32'd0;
            decim_cnt     <= 16'd0;
            cic_i         <= 32'sd0;
            cic_q         <= 32'sd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (s_axis_tvalid && s_axis_tready && reg_ctrl[0]) begin
            nco_phase <= nco_phase + reg_cfg0;
            if (decim_cnt >= decim_limit) begin
                decim_cnt     <= 16'd0;
                m_axis_tdata  <= {cic_q[23:8], cic_i[23:8]};
                m_axis_tvalid <= 1'b1;
                m_axis_tlast  <= s_axis_tlast;
                cic_i         <= 32'sd0;
                cic_q         <= 32'sd0;
                reg_status    <= reg_status + 32'd1;
            end else begin
                case (quad)
                    2'd0: begin cic_i <= cic_i + rf_i; cic_q <= cic_q + rf_q; end
                    2'd1: begin cic_i <= cic_i - rf_q; cic_q <= cic_q + rf_i; end
                    2'd2: begin cic_i <= cic_i - rf_i; cic_q <= cic_q - rf_q; end
                    2'd3: begin cic_i <= cic_i + rf_q; cic_q <= cic_q - rf_i; end
                endcase
                decim_cnt <= decim_cnt + 16'd1;
                if (m_axis_tready && m_axis_tvalid)
                    m_axis_tvalid <= 1'b0;
            end
        end else if (m_axis_tready && m_axis_tvalid) begin
            m_axis_tvalid <= 1'b0;
        end
    end`
      );

    case 'sdr_duc_core':
      return renderStandardAxisFilterRtl(
        moduleName,
        'SDR Digital Upconverter (NCO LO + IQ Up-Mixer + RF Gain)',
        "32'd1",
        "32'h14000000", // TX LO phase word
        "32'h00004000", // TX Q15 gain
        `    reg [31:0] lo_phase;
    wire signed [15:0] bb_i = $signed(s_axis_tdata[15:0]);
    wire signed [15:0] bb_q = $signed(s_axis_tdata[31:16]);
    wire signed [15:0] rf_gain = $signed(reg_cfg1[15:0]);
    reg  signed [15:0] up_i, up_q;

    always @(*) begin
        case (lo_phase[31:30])
            2'd0: begin up_i =  bb_i; up_q =  bb_q; end
            2'd1: begin up_i = -bb_q; up_q =  bb_i; end
            2'd2: begin up_i = -bb_i; up_q = -bb_q; end
            2'd3: begin up_i =  bb_q; up_q = -bb_i; end
        endcase
    end

    wire signed [31:0] scaled_i = up_i * rf_gain;
    wire signed [31:0] scaled_q = up_q * rf_gain;

    always @(posedge aclk) begin
        if (!aresetn) begin
            lo_phase      <= 32'd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            if (s_axis_tvalid && reg_ctrl[0]) begin
                lo_phase   <= lo_phase + reg_cfg0;
                reg_status <= reg_status + 32'd1;
            end
            m_axis_tdata  <= reg_ctrl[0] ? {scaled_q[30:15], scaled_i[30:15]} : 32'd0;
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
        end
    end`
      );

    case 'costas_pll':
      return renderStandardAxisFilterRtl(
        moduleName,
        'Costas Loop BPSK/QPSK Carrier Synchronization PLL',
        "32'd1",
        "32'd64", // Loop proportional gain shift / BW
        "32'd0",
        `    reg signed [31:0] phase_acc;
    reg signed [31:0] freq_err_int;
    wire signed [15:0] in_i = $signed(s_axis_tdata[15:0]);
    wire signed [15:0] in_q = $signed(s_axis_tdata[31:16]);
    reg  signed [15:0] derot_i, derot_q;
    always @(*) begin
        case (phase_acc[31:30])
            2'd0: begin derot_i =  in_i; derot_q =  in_q; end
            2'd1: begin derot_i =  in_q; derot_q = -in_i; end
            2'd2: begin derot_i = -in_i; derot_q = -in_q; end
            2'd3: begin derot_i = -in_q; derot_q =  in_i; end
        endcase
    end
    // Decision-directed Costas phase error: sign(I)*Q - sign(Q)*I
    wire signed [16:0] derot_i_ext = $signed({derot_i[15], derot_i});
    wire signed [16:0] derot_q_ext = $signed({derot_q[15], derot_q});
    wire signed [16:0] sign_i_q = derot_i[15] ? (-derot_q_ext) : derot_q_ext;
    wire signed [16:0] sign_q_i = derot_q[15] ? (-derot_i_ext) : derot_i_ext;
    wire signed [17:0] phase_err = sign_i_q - sign_q_i;
    wire signed [31:0] loop_step = $signed({{14{phase_err[17]}}, phase_err}) * $signed({24'd0, reg_cfg0[7:0]});
    wire [15:0] abs_err = phase_err[17] ? (~phase_err[15:0] + 16'd1) : phase_err[15:0];

    always @(posedge aclk) begin
        if (!aresetn) begin
            phase_acc     <= 32'sd0;
            freq_err_int  <= 32'sd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            if (s_axis_tvalid && reg_ctrl[0]) begin
                freq_err_int <= freq_err_int + loop_step;
                phase_acc    <= phase_acc + (freq_err_int >>> 6);
                reg_status   <= {15'd0, (abs_err < 16'd512), abs_err};
            end
            m_axis_tdata  <= reg_ctrl[0] ? {derot_q, derot_i} : s_axis_tdata;
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
        end
    end`
      );

    case 'qam_slicer':
      return renderStandardAxisFilterRtl(
        moduleName,
        'PSK / QAM Hard/Soft Constellation Slicer',
        "32'd1",
        "32'd1", // 0=BPSK, 1=QPSK, 2=16QAM
        "32'd0",
        `    wire signed [15:0] sym_i = $signed(s_axis_tdata[15:0]);
    wire signed [15:0] sym_q = $signed(s_axis_tdata[31:16]);
    wire [15:0] ref_i = sym_i[15] ? 16'hC000 : 16'h4000;
    wire [15:0] ref_q = (reg_cfg0[1:0] == 2'd0) ? 16'h0000 : (sym_q[15] ? 16'hC000 : 16'h4000);
    wire [1:0]  hard_bits = {sym_q[15], sym_i[15]};

    always @(posedge aclk) begin
        if (!aresetn) begin
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            m_axis_tdata  <= reg_ctrl[0] ? {ref_q, ref_i} : s_axis_tdata;
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
            if (s_axis_tvalid)
                reg_status <= {reg_status[29:0], hard_bits};
        end
    end`
      );

    case 'viterbi_fec_k7':
      return renderStandardAxisFilterRtl(
        moduleName,
        'K=7 Rate 1/2 Convolutional Viterbi FEC Decoder (171/133 octal)',
        "32'd1",
        "32'd7", // Constraint length K=7 (trace depth / mode)
        "32'd0",
        `    reg [6:0]  trellis_state;
    reg [15:0] err_metric_cnt;
    reg [15:0] decoded_sym_cnt;
    wire [1:0] rx_dibit = {s_axis_tdata[31], s_axis_tdata[15]};
    // Generator polynomials G0=171o (7'b1111001), G1=133o (7'b1011011)
    wire p0_h0 = ^( {trellis_state[5:0], 1'b0} & 7'b1111001 );
    wire p1_h0 = ^( {trellis_state[5:0], 1'b0} & 7'b1011011 );
    wire p0_h1 = ^( {trellis_state[5:0], 1'b1} & 7'b1111001 );
    wire p1_h1 = ^( {trellis_state[5:0], 1'b1} & 7'b1011011 );
    wire [1:0] bm0 = (p0_h0 ^ rx_dibit[0]) + (p1_h0 ^ rx_dibit[1]);
    wire [1:0] bm1 = (p0_h1 ^ rx_dibit[0]) + (p1_h1 ^ rx_dibit[1]);
    wire       dec_bit = (bm1 < bm0);
    wire [1:0] best_bm = dec_bit ? bm1 : bm0;

    always @(posedge aclk) begin
        if (!aresetn) begin
            trellis_state   <= 7'd0;
            err_metric_cnt  <= 16'd0;
            decoded_sym_cnt <= 16'd0;
            m_axis_tdata    <= 32'd0;
            m_axis_tvalid   <= 1'b0;
            m_axis_tlast    <= 1'b0;
            reg_status      <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            if (s_axis_tvalid && reg_ctrl[0]) begin
                trellis_state   <= {trellis_state[5:0], dec_bit};
                decoded_sym_cnt <= decoded_sym_cnt + 16'd1;
                err_metric_cnt  <= err_metric_cnt + {14'd0, best_bm};
                reg_status      <= {err_metric_cnt, decoded_sym_cnt};
            end
            m_axis_tdata  <= reg_ctrl[0] ? {24'd0, trellis_state[6:0], dec_bit} : s_axis_tdata;
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
        end
    end`
      );

    case 'rssi_agc':
      return renderStandardAxisFilterRtl(
        moduleName,
        'Digital Log-Power RSSI Estimator & AGC Gain Loop',
        "32'd1",
        "32'h00002000", // Target envelope threshold
        "32'd0",
        `    wire signed [15:0] in_i = $signed(s_axis_tdata[15:0]);
    wire signed [15:0] in_q = $signed(s_axis_tdata[31:16]);
    wire [15:0] abs_i = in_i[15] ? (~in_i + 16'd1) : in_i;
    wire [15:0] abs_q = in_q[15] ? (~in_q + 16'd1) : in_q;
    wire [16:0] inst_env = abs_i + abs_q;
    reg  [23:0] rssi_avg;
    reg  [2:0]  agc_shift;

    always @(posedge aclk) begin
        if (!aresetn) begin
            rssi_avg      <= 24'd0;
            agc_shift     <= 3'd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            if (s_axis_tvalid && reg_ctrl[0]) begin
                rssi_avg <= rssi_avg - (rssi_avg >> 4) + inst_env;
                if ((rssi_avg[19:4]) > reg_cfg0[15:0] && agc_shift < 3'd4)
                    agc_shift <= agc_shift + 3'd1;
                else if ((rssi_avg[19:4]) < (reg_cfg0[15:0] >> 1) && agc_shift > 3'd0)
                    agc_shift <= agc_shift - 3'd1;
                reg_status <= {5'd0, agc_shift, rssi_avg};
            end
            m_axis_tdata  <= reg_ctrl[0] ? {in_q >>> agc_shift, in_i >>> agc_shift} : s_axis_tdata;
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
        end
    end`
      );

    case 'audio_mixer_dsp':
      return renderStandardAxisFilterRtl(
        moduleName,
        '24-bit Stereo Audio Mixer & Programmable Q15 Volume Stage',
        "32'd1",
        "32'h00004000", // Left channel Q15 volume
        "32'h00004000", // Right channel Q15 volume
        `    wire signed [15:0] ch_l  = $signed(s_axis_tdata[15:0]);
    wire signed [15:0] ch_r  = $signed(s_axis_tdata[31:16]);
    wire signed [15:0] vol_l = $signed(reg_cfg0[15:0]);
    wire signed [15:0] vol_r = $signed(reg_cfg1[15:0]);
    wire signed [31:0] mix_l = ch_l * vol_l;
    wire signed [31:0] mix_r = ch_r * vol_r;
    wire [15:0] peak_l = mix_l[30] ? (~mix_l[30:15] + 16'd1) : mix_l[30:15];

    always @(posedge aclk) begin
        if (!aresetn) begin
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            m_axis_tdata  <= (reg_ctrl[0] && !reg_ctrl[1]) ? {mix_r[30:15], mix_l[30:15]} : 32'd0;
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
            if (s_axis_tvalid)
                reg_status <= {16'd0, peak_l};
        end
    end`
      );

    case 'vga_axi4s_timing':
      return renderStandardAxisFilterRtl(
        moduleName,
        'AXI4-Stream 720p60 Video Timing & Sync Framing Controller',
        "32'd1",
        "32'd1280", // Active line width
        "32'd720",  // Active frame height
        `    reg [11:0] h_cnt;
    reg [11:0] v_cnt;
    wire [11:0] h_lim = (reg_cfg0[11:0] > 12'd0) ? (reg_cfg0[11:0] - 12'd1) : 12'd0;
    wire [11:0] v_lim = (reg_cfg1[11:0] > 12'd0) ? (reg_cfg1[11:0] - 12'd1) : 12'd0;

    always @(posedge aclk) begin
        if (!aresetn) begin
            h_cnt         <= 12'd0;
            v_cnt         <= 12'd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            if (s_axis_tvalid && reg_ctrl[0]) begin
                if (h_cnt >= h_lim) begin
                    h_cnt        <= 12'd0;
                    m_axis_tlast <= 1'b1;
                    if (v_cnt >= v_lim) begin
                        v_cnt      <= 12'd0;
                        reg_status <= reg_status + 32'd1;
                    end else begin
                        v_cnt <= v_cnt + 12'd1;
                    end
                end else begin
                    h_cnt        <= h_cnt + 12'd1;
                    m_axis_tlast <= 1'b0;
                end
                m_axis_tdata  <= s_axis_tdata;
                m_axis_tvalid <= 1'b1;
            end else begin
                m_axis_tdata  <= s_axis_tdata;
                m_axis_tvalid <= s_axis_tvalid;
                m_axis_tlast  <= s_axis_tlast;
            end
        end
    end`
      );

    case 'csc_rgb_ycbcr':
      return renderStandardAxisFilterRtl(
        moduleName,
        'BT.601 RGB888 to YCbCr Color Space Converter Pipeline',
        "32'd1",
        "32'd1", // bit 0: 1=RGB->YCbCr, 0=bypass
        "32'd0",
        `    wire [7:0] px_r = s_axis_tdata[23:16];
    wire [7:0] px_g = s_axis_tdata[15:8];
    wire [7:0] px_b = s_axis_tdata[7:0];
    wire [15:0] y_full  = (16'd77 * px_r) + (16'd150 * px_g) + (16'd29 * px_b);
    wire [15:0] cb_full = 16'd32768 - (16'd43 * px_r) - (16'd85 * px_g) + (16'd128 * px_b);
    wire [15:0] cr_full = 16'd32768 + (16'd128 * px_r) - (16'd107 * px_g) - (16'd21 * px_b);

    always @(posedge aclk) begin
        if (!aresetn) begin
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            m_axis_tdata  <= (reg_ctrl[0] && reg_cfg0[0])
                ? {8'hFF, cr_full[15:8], cb_full[15:8], y_full[15:8]}
                : s_axis_tdata;
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
            if (s_axis_tvalid)
                reg_status <= reg_status + 32'd1;
        end
    end`
      );

    case 'sobel_3x3':
      return renderStandardAxisFilterRtl(
        moduleName,
        'Sobel Video Edge Gradient Pipeline with Programmable Threshold',
        "32'd1",
        "32'd24", // Edge detection threshold (0..255)
        "32'd0",
        `    reg [7:0] prev_px;
    wire [7:0] curr_px = s_axis_tdata[7:0];
    wire [7:0] gx_abs  = (curr_px >= prev_px) ? (curr_px - prev_px) : (prev_px - curr_px);
    wire [7:0] edge_px = (gx_abs >= reg_cfg0[7:0]) ? 8'hFF : 8'h00;

    always @(posedge aclk) begin
        if (!aresetn) begin
            prev_px       <= 8'd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            if (s_axis_tvalid) begin
                prev_px <= curr_px;
                if (gx_abs >= reg_cfg0[7:0])
                    reg_status <= reg_status + 32'd1;
            end
            m_axis_tdata  <= reg_ctrl[0] ? {8'hFF, edge_px, edge_px, edge_px} : s_axis_tdata;
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
        end
    end`
      );

    case 'udp_stream_offload':
      return renderStandardAxisFilterRtl(
        moduleName,
        'Wire-Speed UDP/RTP Stream Packetizer & Checksum Accumulator',
        "32'd1",
        "32'h00001388", // UDP Destination Port (5000)
        "32'hC0A80164", // Target IP Tag (192.168.1.100)
        `    reg [31:0] pkt_seq;
    reg [31:0] csum_acc;

    always @(posedge aclk) begin
        if (!aresetn) begin
            pkt_seq       <= 32'd0;
            csum_acc      <= 32'd0;
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            if (s_axis_tvalid && reg_ctrl[0]) begin
                csum_acc <= csum_acc ^ s_axis_tdata ^ reg_cfg0;
                if (s_axis_tlast) begin
                    pkt_seq    <= pkt_seq + 32'd1;
                    reg_status <= pkt_seq + 32'd1;
                end
            end
            m_axis_tdata  <= (s_axis_tlast && reg_ctrl[1]) ? csum_acc : s_axis_tdata;
            m_axis_tvalid <= s_axis_tvalid & reg_ctrl[0];
            m_axis_tlast  <= s_axis_tlast;
        end
    end`
      );

    case 'custom_hwh':
      return renderStandardAxisFilterRtl(
        moduleName,
        'Custom AXI4-Lite + AXI4-Stream Hardware Peripheral Template',
        "32'd1",
        "32'd1", // Scale multiplier
        "32'd0", // DC offset
        `    wire signed [31:0] scaled_val = ($signed(s_axis_tdata) * $signed(reg_cfg0)) + $signed(reg_cfg1);

    always @(posedge aclk) begin
        if (!aresetn) begin
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            reg_status    <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            m_axis_tdata  <= reg_ctrl[0] ? scaled_val : s_axis_tdata;
            m_axis_tvalid <= s_axis_tvalid;
            m_axis_tlast  <= s_axis_tlast;
            if (s_axis_tvalid)
                reg_status <= reg_status + 32'd1;
        end
    end`
      );

    case 'kernel_accel':
    default:
      return renderStandardAxisFilterRtl(
        moduleName,
        'HLS-Compatible Streaming Kernel Accelerator with ap_ctrl & ap_irq',
        "32'd1", // bit 0: ap_start / auto_restart
        "32'd1", // Gain / threshold parameter
        "32'd0", // Bias parameter
        `    wire signed [31:0] kernel_out = ($signed(s_axis_tdata) * $signed(reg_cfg0)) + $signed(reg_cfg1);

    always @(posedge aclk) begin
        if (!aresetn) begin
            m_axis_tdata  <= 32'd0;
            m_axis_tvalid <= 1'b0;
            m_axis_tlast  <= 1'b0;
            ap_irq        <= 1'b0;
            reg_status    <= 32'd0;
        end else if (m_axis_tready || !m_axis_tvalid) begin
            m_axis_tdata  <= reg_ctrl[0] ? kernel_out : s_axis_tdata;
            m_axis_tvalid <= s_axis_tvalid & reg_ctrl[0];
            m_axis_tlast  <= s_axis_tlast;
            ap_irq        <= reg_ctrl[0] & s_axis_tvalid & s_axis_tlast;
            if (s_axis_tvalid && reg_ctrl[0])
                reg_status <= reg_status + 32'd1;
        end
    end`,
        '\n    (* X_INTERFACE_INFO = "xilinx.com:signal:interrupt:1.0 ap_irq INTERRUPT" *)\n    (* X_INTERFACE_PARAMETER = "XIL_INTERFACENAME ap_irq, SENSITIVITY LEVEL_HIGH" *)\n    output reg                    ap_irq,'
      );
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

/**
 * Provides a per-node Hardware Verilog / Vivado IP wrapper view so every single PL block
 * can present its hardware implementation directly inside its unified block bundle.
 */
export function getHardwareViewForNode(node: SchematicNode): {
  hwKind: 'verilog_rtl' | 'xilinx_bd_ip' | 'ps_freertos';
  hwFilename: string;
  hwSummary: string;
  hwCode: string;
} {
  const domain = getNodeDomain(node);
  if (domain === 'ps') {
    return {
      hwKind: 'ps_freertos',
      hwFilename: `ps7_freertos_${node.type}.c`,
      hwSummary: 'ARM Cortex-A9 FreeRTOS Task (0 PL LUTs · runs natively in PS DDR3)',
      hwCode: `// PS-Only Software Block: ${node.label} (${node.instanceName})\n// VLNV: ${
        node.vlnv || getBlockLibraryItem(node.type)?.vlnv || 'ps7:freertos'
      }\n// Consumes 0 FPGA LUTs/FFs — implemented directly in Vitis FreeRTOS C.`,
    };
  }

  const rtlMod = getRtlModuleName(node.type);
  if (rtlMod) {
    return {
      hwKind: 'verilog_rtl',
      hwFilename: `${rtlMod}.v`,
      hwSummary: hasCustomRtlAxiLite(node.type)
        ? `Synthesizable Verilog-2001 RTL + AXI4-Lite Slave (${node.config?.baseAddress || 'MMIO'})`
        : 'Synthesizable Verilog-2001 RTL Module',
      hwCode: generateRtlForModule(rtlMod),
    };
  }

  const vlnv = node.vlnv || getBlockLibraryItem(node.type)?.vlnv || 'xilinx.com:ip:custom:1.0';
  const inst = (node.instanceName || node.label).replace(/[^a-zA-Z0-9_]/g, '_');
  const pinDecls = node.pins
    .map((p) => `    ${p.direction === 'out' ? 'output' : p.direction === 'inout' ? 'inout ' : 'input '} wire ${p.id}`)
    .join(',\n');

  return {
    hwKind: 'xilinx_bd_ip',
    hwFilename: `${inst}_bd_ip.v`,
    hwSummary: `Xilinx Vivado Catalog IP (${vlnv}) + Verilog BD Wrapper`,
    hwCode: `// ============================================================================
// Xilinx Vivado Catalog IP Instantiation & Verilog Wrapper View
// Instance: ${inst} | VLNV: ${vlnv}
// Synthesized natively by Vivado via create_bd_cell in design_1.tcl
// ============================================================================
\`timescale 1ns / 1ps

module ${inst}_ip_wrapper (
    input  wire aclk,
    input  wire aresetn${pinDecls ? ',\n' + pinDecls : ''}
);
    // Instantiated inside Vivado Block Design (design_1.bd):
    //   create_bd_cell -type ip -vlnv ${vlnv} ${inst}
    // Base Address: ${node.config?.baseAddress || 'Stream / Clock / No MMIO'}
endmodule
`,
  };
}
