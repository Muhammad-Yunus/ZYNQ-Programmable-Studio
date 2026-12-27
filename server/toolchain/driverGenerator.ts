import { getNodeDomain } from '../../src/shared/blockTemplates';
import type {
  BlockImplementationBundle,
  DriverSourceFile,
  PinMapping,
  ProjectRecord,
  SchematicNode,
} from '../../src/shared/types';
import { getHardwareViewForNode, hasCustomRtlAxiLite } from './verilogTemplates';

function sanitizeId(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^(\d)/, '_$1');
}

function extractHexAddr(raw: unknown, fallback = '0x08000000'): string {
  if (typeof raw === 'string') {
    const m = raw.match(/0x[0-9a-fA-F]+/);
    if (m) {
      const val = parseInt(m[0], 16);
      // EBAZ4205 has 256MB DDR3 (0x00100000 .. 0x0FFFFFFF)
      if (Number.isFinite(val) && val >= 0x00100000 && val <= 0x0f800000) {
        return m[0];
      }
    }
  }
  return fallback;
}

interface GeneratedBlockDriver {
  headerFilename: string;
  sourceFilename: string;
  driverSummary: string;
  headerContent: string;
  sourceContent: string;
  initCall: string;
  pollCall: string;
  irqAckCall?: string;
}

function buildAxiLiteRtlDriver(
  inst: string,
  node: SchematicNode,
  cfg0Label: string,
  cfg1Label: string,
  extraMethodsHeader: string,
  extraMethodsSource: string,
  defaultCfg0Expr: string,
  defaultCfg1Expr: string,
  summary: string,
  defaultCtrlExpr = '0x00000001U'
): GeneratedBlockDriver {
  const upper = inst.toUpperCase();
  const baseAddr = node.config?.baseAddress || '0x43C00000';
  const slug = inst.toLowerCase();
  const hFile = `drv_${slug}.h`;
  const cFile = `drv_${slug}.c`;
  const guard = `DRV_${upper}_H`;

  const headerContent = `// ============================================================================
// ZYNQ Programmable Studio — Vitis C Driver Header (${hFile})
// PL Block: ${node.label} (${node.type}) | Base Address: ${baseAddr}
// ============================================================================
#ifndef ${guard}
#define ${guard}

#include <stdint.h>
#include "xil_io.h"
#include "xparameters.h"

#ifndef XPAR_${upper}_BASEADDR
#ifdef XPAR_${upper}_S_AXI_BASEADDR
#define XPAR_${upper}_BASEADDR XPAR_${upper}_S_AXI_BASEADDR
#else
#define XPAR_${upper}_BASEADDR ${baseAddr}U
#endif
#endif

#define ${upper}_REG_CTRL_OFFSET   0x00U
#define ${upper}_REG_CFG0_OFFSET   0x04U /* ${cfg0Label} */
#define ${upper}_REG_CFG1_OFFSET   0x08U /* ${cfg1Label} */
#define ${upper}_REG_STATUS_OFFSET 0x0CU

typedef struct {
    uintptr_t BaseAddr;
    uint32_t  LastStatus;
    uint8_t   Enabled;
} ${inst}_Drv_t;

int      ${inst}_Init(${inst}_Drv_t *Inst, uintptr_t BaseAddr);
void     ${inst}_SetEnable(${inst}_Drv_t *Inst, uint8_t Enable);
void     ${inst}_Configure(${inst}_Drv_t *Inst, uint32_t Cfg0, uint32_t Cfg1);
uint32_t ${inst}_ReadStatus(${inst}_Drv_t *Inst);
${extraMethodsHeader}
#endif /* ${guard} */
`;

  const sourceContent = `// ============================================================================
// ZYNQ Programmable Studio — Vitis C Driver Source (${cFile})
// Interacts with PL module rtl/${node.type} over AXI4-Lite (M_AXI_GP0)
// ============================================================================
#include "${hFile}"

int ${inst}_Init(${inst}_Drv_t *Inst, uintptr_t BaseAddr) {
    if (!Inst) return -1;
    Inst->BaseAddr   = BaseAddr ? BaseAddr : (uintptr_t)XPAR_${upper}_BASEADDR;
    Inst->Enabled    = 1U;
    Inst->LastStatus = 0U;
    Xil_Out32(Inst->BaseAddr + ${upper}_REG_CFG0_OFFSET, ${defaultCfg0Expr});
    Xil_Out32(Inst->BaseAddr + ${upper}_REG_CFG1_OFFSET, ${defaultCfg1Expr});
    Xil_Out32(Inst->BaseAddr + ${upper}_REG_CTRL_OFFSET, ${defaultCtrlExpr});
    return 0;
}

void ${inst}_SetEnable(${inst}_Drv_t *Inst, uint8_t Enable) {
    if (!Inst || !Inst->BaseAddr) return;
    Inst->Enabled = Enable ? 1U : 0U;
    Xil_Out32(Inst->BaseAddr + ${upper}_REG_CTRL_OFFSET, Inst->Enabled ? 1U : 0U);
}

void ${inst}_Configure(${inst}_Drv_t *Inst, uint32_t Cfg0, uint32_t Cfg1) {
    if (!Inst || !Inst->BaseAddr) return;
    Xil_Out32(Inst->BaseAddr + ${upper}_REG_CFG0_OFFSET, Cfg0);
    Xil_Out32(Inst->BaseAddr + ${upper}_REG_CFG1_OFFSET, Cfg1);
}

uint32_t ${inst}_ReadStatus(${inst}_Drv_t *Inst) {
    if (!Inst || !Inst->BaseAddr) return 0U;
    Inst->LastStatus = Xil_In32(Inst->BaseAddr + ${upper}_REG_STATUS_OFFSET);
    return Inst->LastStatus;
}
${extraMethodsSource}`;

  return {
    headerFilename: hFile,
    sourceFilename: cFile,
    driverSummary: summary,
    headerContent,
    sourceContent,
    initCall: `${inst}_Init(&x${inst}, XPAR_${upper}_BASEADDR);`,
    pollCall: `${inst}_ReadStatus(&x${inst});`,
  };
}

export interface DriverGenContext {
  gpioBaseAddr?: string;
  fftSize?: number;
  hasPlFft?: boolean;
  cmaBaseAddr?: string;
  sampleRateHz?: number;
}

export function generateBlockDriver(
  node: SchematicNode,
  overrideGpioBaseAddr?: string | DriverGenContext
): GeneratedBlockDriver {
  const ctx: DriverGenContext =
    typeof overrideGpioBaseAddr === 'string'
      ? { gpioBaseAddr: overrideGpioBaseAddr }
      : overrideGpioBaseAddr || {};
  const inst = sanitizeId(node.instanceName || node.label);
  const upper = inst.toUpperCase();
  const slug = inst.toLowerCase();
  const hFile = `drv_${slug}.h`;
  const cFile = `drv_${slug}.c`;
  const domain = getNodeDomain(node);
  const baseAddr = node.config?.baseAddress || '0x43C00000';

  // ==================== PS BLOCKS (ARM Cortex-A9 FreeRTOS) ====================
  if (domain === 'ps') {
    const guard = `TASK_${upper}_H`;
    let body = '';
    let initCall = `${inst}_Init();`;
    let pollCall = `${inst}_Step();`;
    let summary = 'FreeRTOS Cortex-A9 Software Module';

    switch (node.type) {
      case 'ps_fclk':
        summary = 'PS7 FCLK0 Fabric Clock Reference Telemetry';
        body = `#include "${hFile}"
#include "xparameters.h"
#include "xil_printf.h"

int ${inst}_Init(void) {
#ifdef XPAR_CPU_CORTEXA9_0_CPU_CLK_FREQ_HZ
    xil_printf("[${inst}] Cortex-A9 @ %lu MHz | FCLK_CLK0 active\\r\\n",
               (unsigned long)(XPAR_CPU_CORTEXA9_0_CPU_CLK_FREQ_HZ / 1000000UL));
#endif
    return 0;
}

void ${inst}_Step(void) {
}
`;
        break;

      case 'ps_mio_i2c':
        summary = 'Xilinx XIicPs MIO26/27 DS1307 RTC Driver (Timeout-Guarded)';
        body = `#include "${hFile}"
#include "xiicps.h"

static XIicPs xRtcI2c;
static uint8_t ucRtcBuf[8];
static uint8_t ucRtcReady = 0U;

int ${inst}_Init(void) {
#ifdef XPAR_XIICPS_0_DEVICE_ID
    XIicPs_Config *cfg = XIicPs_LookupConfig(XPAR_XIICPS_0_DEVICE_ID);
    if (!cfg) return -1;
    if (XIicPs_CfgInitialize(&xRtcI2c, cfg, cfg->BaseAddress) != XST_SUCCESS) return -1;
    XIicPs_SetSClk(&xRtcI2c, 100000U);
    ucRtcReady = 1U;
#endif
    return ucRtcReady ? 0 : -1;
}

void ${inst}_Step(void) {
    if (!ucRtcReady) return;
#ifdef XPAR_XIICPS_0_DEVICE_ID
    uint8_t regAddr = 0x00U;
    if (XIicPs_MasterSendPolled(&xRtcI2c, &regAddr, 1, 0x68U) == XST_SUCCESS) {
        for (uint32_t to = 0U; to < 20000U && XIicPs_BusIsBusy(&xRtcI2c); to++) {}
        XIicPs_MasterRecvPolled(&xRtcI2c, ucRtcBuf, 7, 0x68U);
    }
#else
    (void)ucRtcBuf;
#endif
}
`;
        break;

      case 'ps_gpio_blink': {
        const gpioBase = ctx.gpioBaseAddr || node.config?.baseAddress || '0x41200000';
        summary = 'FreeRTOS Task wrapping Xilinx XGpio PL LED Blink Driver (W13 Green / W14 Red)';
        body = `#include "${hFile}"
#include "FreeRTOS.h"
#include "task.h"
#include "xgpio.h"
#include "xil_io.h"
#include "xil_printf.h"
#include "xparameters.h"

#define ${upper}_GPIO_BASEADDR ${gpioBase}U
#define ${upper}_LED_GREEN_BIT 0x01U /* EBAZ4205 W13 (active-low on PCB) */
#define ${upper}_LED_RED_BIT   0x02U /* EBAZ4205 W14 (active-low on PCB) */
#define ${upper}_BLINK_MS      500U

static XGpio xLedGpio;
static uint8_t ucLedDriverReady = 0U;
static uintptr_t ulLedBaseAddr = (uintptr_t)${upper}_GPIO_BASEADDR;
static volatile uint32_t ulBlinkCount = 0U;

static void v${inst}_WriteMask(uint32_t mask) {
    if (ucLedDriverReady) {
        XGpio_DiscreteWrite(&xLedGpio, 1U, mask);
    } else {
        Xil_Out32(ulLedBaseAddr + 0x00U, mask);
    }
}

static void v${inst}_BlinkTask(void *pvParameters) {
    (void)pvParameters;
    uint32_t mask = ${upper}_LED_GREEN_BIT;
    for (;;) {
        v${inst}_WriteMask(mask);
        ulBlinkCount++;
        if ((ulBlinkCount % 10U) == 0U) {
            xil_printf("[${inst}] LED toggle #%lu (mask=0x%02lx, W13/W14)\\r\\n",
                       (unsigned long)ulBlinkCount, (unsigned long)mask);
        }
        /* Alternate W13 (Green) and W14 (Red) every ${upper}_BLINK_MS ms */
        mask ^= (${upper}_LED_GREEN_BIT | ${upper}_LED_RED_BIT);
        vTaskDelay(pdMS_TO_TICKS(${upper}_BLINK_MS));
    }
}

int ${inst}_Init(void) {
#if defined(SDT)
    if (XGpio_Initialize(&xLedGpio, (UINTPTR)ulLedBaseAddr) == XST_SUCCESS) {
        XGpio_SetDataDirection(&xLedGpio, 1U, 0x00U);
        ucLedDriverReady = 1U;
    }
#elif defined(XPAR_AXI_GPIO_LED_DEVICE_ID)
    if (XGpio_Initialize(&xLedGpio, XPAR_AXI_GPIO_LED_DEVICE_ID) == XST_SUCCESS) {
        XGpio_SetDataDirection(&xLedGpio, 1U, 0x00U);
        ucLedDriverReady = 1U;
    }
#elif defined(XPAR_GPIO_0_DEVICE_ID)
    if (XGpio_Initialize(&xLedGpio, XPAR_GPIO_0_DEVICE_ID) == XST_SUCCESS) {
        XGpio_SetDataDirection(&xLedGpio, 1U, 0x00U);
        ucLedDriverReady = 1U;
    }
#endif
    if (!ucLedDriverReady) {
        /* Direct AXI GPIO register fallback (TRI @ +0x04 = 0x00 -> all outputs) */
        Xil_Out32(ulLedBaseAddr + 0x04U, 0x00U);
    }
    xil_printf("[${inst}] FreeRTOS XGpio LED task ready @ 0x%08lx (%s)\\r\\n",
               (unsigned long)ulLedBaseAddr, ucLedDriverReady ? "XGpio" : "MMIO");
    xTaskCreate(v${inst}_BlinkTask, "${inst}_Task", 512, NULL, 2, NULL);
    return 0;
}

void ${inst}_Step(void) {
    /* Autonomous blink runs inside v${inst}_BlinkTask via vTaskDelay(). */
}
`;
        break;
      }

      case 'ps_sd_fatfs':
        summary = 'Xilinx xilffs SDIO0 (MIO40..45) FatFs Logger Driver';
        body = `#include "${hFile}"
#include "ff.h"

static FATFS xSdFatFs;
static uint8_t ucMounted = 0U;

int ${inst}_Init(void) {
    FRESULT res = f_mount(&xSdFatFs, "0:/", 1);
    ucMounted = (res == FR_OK) ? 1U : 0U;
    return ucMounted ? 0 : -1;
}

void ${inst}_Step(void) {
    static uint32_t ulWriteDiv = 0U;
    if (!ucMounted || ((++ulWriteDiv % 20U) != 0U)) return;
    FIL fil;
    UINT bw = 0U;
    if (f_open(&fil, "0:/zynqlog.bin", FA_OPEN_APPEND | FA_WRITE) == FR_OK) {
        const uint32_t marker = 0x5A594E51U;
        f_write(&fil, &marker, sizeof(marker), &bw);
        f_close(&fil);
    }
}
`;
        break;

      case 'ps_pid_ctrl':
        summary = 'FreeRTOS 20 kHz Fixed-Point / Float PID Control Loop';
        body = `#include "${hFile}"

static float fPidIntegral = 0.0f;
static float fPidPrevErr  = 0.0f;
static volatile float fPidCmdOut = 0.0f;

int ${inst}_Init(void) {
    fPidIntegral = 0.0f;
    fPidPrevErr  = 0.0f;
    fPidCmdOut   = 0.0f;
    return 0;
}

void ${inst}_Step(void) {
    const float sp = 1.0f;
    const float fb = fPidCmdOut * 0.85f;
    const float err = sp - fb;
    fPidIntegral += err * 0.00005f;
    const float deriv = (err - fPidPrevErr) * 20000.0f;
    fPidPrevErr = err;
    float out = (1.25f * err) + (0.4f * fPidIntegral) + (0.001f * deriv);
    if (out > 2.0f) out = 2.0f;
    if (out < -2.0f) out = -2.0f;
    fPidCmdOut = out;
}
`;
        break;

      case 'ps_kalman':
        summary = 'ARM NEON 6-DOF Scalar/Vector Kalman State Estimator';
        body = `#include "${hFile}"

static float fStateX = 0.0f;
static float fCovP   = 1.0f;

int ${inst}_Init(void) {
    fStateX = 0.0f;
    fCovP   = 1.0f;
    return 0;
}

void ${inst}_Step(void) {
    const float Q = 0.01f, R = 0.1f;
    const float predP = fCovP + Q;
    const float K = predP / (predP + R);
    fStateX = fStateX + K * (1.0f - fStateX);
    fCovP = (1.0f - K) * predP;
}
`;
        break;

      case 'fft_dsp':
        summary = 'ARM Cortex-A9 NEON Complex FFT Peak Bin & SNR Analyzer';
        body = `#include "${hFile}"

static volatile uint32_t ulPeakBin = 0U;
static volatile uint32_t ulPeakPow = 0U;

int ${inst}_Init(void) {
    ulPeakBin = 0U;
    ulPeakPow = 0U;
    return 0;
}

void ${inst}_Step(void) {
    const volatile int16_t *iq = (const volatile int16_t *)(uintptr_t)${extractHexAddr(node.config?.dmaHeap, '0x08000000')}U;
    uint32_t bestPow = 0U;
    uint32_t bestIdx = 0U;
    for (uint32_t k = 0U; k < 64U; k++) {
        int32_t re = iq[2U * k];
        int32_t im = iq[2U * k + 1U];
        uint32_t p = (uint32_t)(re * re + im * im);
        if (p > bestPow) {
            bestPow = p;
            bestIdx = k;
        }
    }
    ulPeakBin = bestIdx;
    ulPeakPow = bestPow;
    (void)ulPeakBin;
    (void)ulPeakPow;
}
`;
        break;

      case 'ps_framebuf':
        summary = 'DDR3 720p ARGB32 Double Framebuffer SMPTE Pattern Generator';
        body = `#include "${hFile}"
#include "xil_cache.h"

static uint32_t ulFrameSeq = 0U;

int ${inst}_Init(void) {
    volatile uint32_t *fb = (volatile uint32_t *)(uintptr_t)${extractHexAddr(node.config?.dmaHeap, '0x08000000')}U;
    static const uint32_t bars[8] = {
        0xFFFFFFFFU, 0xFFFFFF00U, 0xFF00FFFFU, 0xFF00FF00U,
        0xFFFF00FFU, 0xFFFF0000U, 0xFF0000FFU, 0xFF101010U
    };
    for (uint32_t y = 0U; y < 720U; y++) {
        for (uint32_t x = 0U; x < 1280U; x++) {
            fb[(y * 1280U) + x] = bars[(x * 8U) / 1280U];
        }
    }
    Xil_DCacheFlushRange((uintptr_t)fb, 1280U * 720U * 4U);
    ulFrameSeq = 1U;
    return 0;
}

void ${inst}_Step(void) {
    volatile uint32_t *fb = (volatile uint32_t *)(uintptr_t)${extractHexAddr(node.config?.dmaHeap, '0x08000000')}U;
    uint32_t row = ulFrameSeq % 720U;
    for (uint32_t x = 0U; x < 1280U; x += 4U) {
        fb[(row * 1280U) + x] = 0xFF00FF88U;
    }
    Xil_DCacheFlushRange((uintptr_t)&fb[row * 1280U], 1280U * 4U);
    ulFrameSeq++;
}
`;
        break;

      case 'memory_cma':
        summary = 'Zynq-7010 256MB DDR3 Non-Cacheable CMA Pool Manager';
        body = `#include "${hFile}"
#include "xil_mmu.h"

static uint8_t ucCmaReady = 0U;

int ${inst}_Init(void) {
    const uintptr_t base = (uintptr_t)${extractHexAddr(node.config?.baseAddress || node.config?.dmaHeap, '0x08000000')}U;
    if (base >= 0x00100000U && base < 0x0F800000U) {
        Xil_SetTlbAttributes(base, 0x14de2U);
        ucCmaReady = 1U;
        return 0;
    }
    return -1;
}

void ${inst}_Step(void) {
    (void)ucCmaReady;
}
`;
        break;

      case 'ps_sdr_task':
        summary = 'FreeRTOS PS FM/SSB IQ Quadrature Demodulator Task';
        body = `#include "${hFile}"
#include <math.h>

static int16_t sPrevI = 0, sPrevQ = 0;
static volatile int16_t sDemodAudioSample = 0;

int ${inst}_Init(void) {
    sPrevI = 0;
    sPrevQ = 0;
    sDemodAudioSample = 0;
    return 0;
}

void ${inst}_Step(void) {
    const volatile int16_t *iq = (const volatile int16_t *)(uintptr_t)${extractHexAddr(node.config?.dmaHeap, '0x08000000')}U;
    int16_t curI = iq[0], curQ = iq[1];
    int32_t cross = (int32_t)sPrevI * curQ - (int32_t)sPrevQ * curI;
    sPrevI = curI;
    sPrevQ = curQ;
    sDemodAudioSample = (int16_t)(cross >> 15);
    (void)sDemodAudioSample;
}
`;
        break;

      case 'ps_audio_codec':
        summary = 'FreeRTOS 4096-Sample PCM Audio Ring Buffer DSP';
        body = `#include "${hFile}"

static int16_t sAudioRing[4096];
static volatile uint32_t ulAudioRingHead = 0U;

int ${inst}_Init(void) {
    ulAudioRingHead = 0U;
    for (uint32_t i = 0U; i < 4096U; i++) {
        sAudioRing[i] = 0;
    }
    return 0;
}

void ${inst}_Step(void) {
    const volatile int16_t *pcm = (const volatile int16_t *)(uintptr_t)${extractHexAddr(node.config?.dmaHeap, '0x08000000')}U;
    int32_t mixed = ((int32_t)pcm[0] + (int32_t)pcm[1]) >> 1;
    sAudioRing[ulAudioRingHead] = (int16_t)mixed;
    ulAudioRingHead = (ulAudioRingHead + 1U) & 0x0FFFU;
}
`;
        break;

      case 'ps_lwip': {
        const parseIpv4 = (raw: unknown, fb: [number, number, number, number]): [number, number, number, number] => {
          if (typeof raw !== 'string') return fb;
          const parts = raw.trim().split('.').map((p) => Number(p));
          if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return fb;
          return [parts[0], parts[1], parts[2], parts[3]];
        };
        const ipMode = String(node.config?.ipMode || 'static') === 'dhcp' ? 'dhcp' : 'static';
        const staticIp = parseIpv4(node.config?.staticIp, [192, 168, 1, 110]);
        const netmask = parseIpv4(node.config?.netmask, [255, 255, 255, 0]);
        const gateway = parseIpv4(node.config?.gateway, [192, 168, 1, 1]);
        const rawPort = Number(node.config?.tcpPort ?? 5001);
        const tcpPort = Number.isFinite(rawPort) ? Math.max(1, Math.min(65535, Math.round(rawPort))) : 5001;
        const cmaBase = extractHexAddr(ctx.cmaBaseAddr, '0x08000000');
        const fftBins = [256, 512, 1024, 2048, 4096, 8192].reduce((a, b) =>
          Math.abs(b - Number(ctx.fftSize || 1024)) < Math.abs(a - Number(ctx.fftSize || 1024)) ? b : a
        );
        const sampleRateHz = Math.round(Number(ctx.sampleRateHz || 50000000));
        const hasPlFftFlag = ctx.hasPlFft ? 1 : 0;

        summary = `FreeRTOS lwIP TCP FFT Streaming Server (${ipMode === 'dhcp' ? 'DHCP->' : ''}${staticIp.join('.')}:${tcpPort})`;
        body = `#include "${hFile}"
#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "xil_cache.h"
#include "xil_printf.h"
#include "xparameters.h"
#include "netif/xadapter.h"
#include "lwip/init.h"
#include "lwip/err.h"
#include "lwip/tcpip.h"
#include "lwip/inet.h"
#include "lwip/ip_addr.h"
#include "lwip/netif.h"
#include "lwip/sockets.h"
#include "lwip/sys.h"
#if LWIP_DHCP
#include "lwip/dhcp.h"
#endif

#if defined(XPAR_XEMACPS_0_BASEADDR)
#define ${upper}_EMAC_BASEADDR XPAR_XEMACPS_0_BASEADDR
#elif defined(XPAR_PS7_ETHERNET_0_BASEADDR)
#define ${upper}_EMAC_BASEADDR XPAR_PS7_ETHERNET_0_BASEADDR
#else
#define ${upper}_EMAC_BASEADDR 0xE000B000U
#endif

#define ${upper}_USE_DHCP      ${ipMode === 'dhcp' ? 1 : 0}
#define ${upper}_TCP_PORT      ${tcpPort}
#define ${upper}_FFT_BINS      ${fftBins}U
#define ${upper}_SAMPLE_RATE   ${sampleRateHz}U
#define ${upper}_HAS_PL_FFT    ${hasPlFftFlag}U
#define ${upper}_CMA_BASEADDR  ${cmaBase}U
#define ${upper}_FRAME_MS      33U /* ~30 FFT frames/sec max */
#define ${upper}_MAGIC_ZFFT    0x5446465AU /* ASCII "ZFFT" little-endian */

typedef struct __attribute__((packed)) {
    uint32_t magic;       /* 0x5446465A ("ZFFT") */
    uint32_t seq;         /* Incrementing frame sequence number */
    uint32_t sample_rate; /* ADC sample rate in Hz */
    uint16_t fft_bins;    /* Number of uint16 magnitude bins following header */
    uint16_t flags;       /* bit0: 1 = PL xfft:9.1 + CORDIC mag, 0 = PS/raw */
} ZfftFrameHeader_t;

static struct netif xServerNetif;
static uint8_t ucNetStarted = 0U;
static uint16_t usMagBuf[${upper}_FFT_BINS];

static void vPrintIp(const char *label, const ip4_addr_t *ip) {
    xil_printf("  %-8s %u.%u.%u.%u\\r\\n", label,
               ip4_addr1(ip), ip4_addr2(ip), ip4_addr3(ip), ip4_addr4(ip));
}

static int iSendAll(int sock, const void *buf, size_t len) {
    const uint8_t *p = (const uint8_t *)buf;
    size_t sent = 0U;
    while (sent < len) {
        int n = lwip_send(sock, p + sent, len - sent, 0);
        if (n <= 0) return -1;
        sent += (size_t)n;
    }
    return 0;
}

static void v${inst}_TcpServerTask(void *pvParameters) {
    (void)pvParameters;
    int listenSock = lwip_socket(AF_INET, SOCK_STREAM, 0);
    if (listenSock < 0) {
        xil_printf("[${inst}] ERROR: lwip_socket() failed\\r\\n");
        vTaskDelete(NULL);
        return;
    }

    int opt = 1;
    lwip_setsockopt(listenSock, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons(${upper}_TCP_PORT);
    addr.sin_addr.s_addr = INADDR_ANY;

    if (lwip_bind(listenSock, (struct sockaddr *)&addr, sizeof(addr)) < 0 ||
        lwip_listen(listenSock, 1) < 0) {
        xil_printf("[${inst}] ERROR: bind/listen on port %d failed\\r\\n", ${upper}_TCP_PORT);
        lwip_close(listenSock);
        vTaskDelete(NULL);
        return;
    }

    xil_printf("[${inst}] TCP FFT server listening on port %d (ZFFT, %u bins, %s)\\r\\n",
               ${upper}_TCP_PORT, (unsigned)${upper}_FFT_BINS,
               ${upper}_HAS_PL_FFT ? "PL xfft+CORDIC" : "CMA");

    uint32_t seq = 0U;
    for (;;) {
        struct sockaddr_in cliAddr;
        socklen_t cliLen = sizeof(cliAddr);
        int cliSock = lwip_accept(listenSock, (struct sockaddr *)&cliAddr, &cliLen);
        if (cliSock < 0) {
            vTaskDelay(pdMS_TO_TICKS(100));
            continue;
        }
        xil_printf("[${inst}] Client connected: %s:%u\\r\\n",
                   inet_ntoa(cliAddr.sin_addr), (unsigned)ntohs(cliAddr.sin_port));

        for (;;) {
            /* Refresh DDR3 CMA cache line written by AXI DMA S2MM */
            Xil_DCacheInvalidateRange(${upper}_CMA_BASEADDR, ${upper}_FFT_BINS * sizeof(uint32_t));
            const volatile uint32_t *cmaWords = (const volatile uint32_t *)(uintptr_t)${upper}_CMA_BASEADDR;

            /* Extract 16-bit magnitude bin from CORDIC {phase[31:16], mag[15:0]} */
            for (uint32_t i = 0U; i < ${upper}_FFT_BINS; i++) {
                usMagBuf[i] = (uint16_t)(cmaWords[i] & 0xFFFFU);
            }

            ZfftFrameHeader_t hdr;
            hdr.magic       = ${upper}_MAGIC_ZFFT;
            hdr.seq         = seq++;
            hdr.sample_rate = ${upper}_SAMPLE_RATE;
            hdr.fft_bins    = (uint16_t)${upper}_FFT_BINS;
            hdr.flags       = (uint16_t)${upper}_HAS_PL_FFT;

            if (iSendAll(cliSock, &hdr, sizeof(hdr)) < 0 ||
                iSendAll(cliSock, usMagBuf, sizeof(usMagBuf)) < 0) {
                xil_printf("[${inst}] Client disconnected\\r\\n");
                break;
            }
            vTaskDelay(pdMS_TO_TICKS(${upper}_FRAME_MS));
        }
        lwip_close(cliSock);
    }
}

static void v${inst}_TcpipInitDone(void *arg) {
    sys_sem_t *sem = (sys_sem_t *)arg;
    sys_sem_signal(sem);
}

extern void vZynqDbgStage(uint32_t stage, uint32_t err_code) __attribute__((weak));
extern void vZynqDbgLog(const char *msg) __attribute__((weak));
static void v${inst}_DbgStage(uint32_t s, uint32_t e) { if (vZynqDbgStage) vZynqDbgStage(s, e); }
static void v${inst}_DbgLog(const char *m) { if (vZynqDbgLog) vZynqDbgLog(m); }

static void v${inst}_NetworkThread(void *pvParameters) {
    (void)pvParameters;
    unsigned char macAddr[6] = { 0x00, 0x0A, 0x35, 0x42, 0x05, 0x10 };
    ip4_addr_t ipaddr, nm, gw;

    IP4_ADDR(&ipaddr, ${staticIp[0]}, ${staticIp[1]}, ${staticIp[2]}, ${staticIp[3]});
    IP4_ADDR(&nm,     ${netmask[0]}, ${netmask[1]}, ${netmask[2]}, ${netmask[3]});
    IP4_ADDR(&gw,     ${gateway[0]}, ${gateway[1]}, ${gateway[2]}, ${gateway[3]});

    /* FreeRTOS SOCKET_API requires tcpip_init() so tcpip_thread & mailbox start */
    v${inst}_DbgStage(0x41U, 0U);
    v${inst}_DbgLog("[${inst}] Calling tcpip_init()...\\r\\n");
    xil_printf("[${inst}] Calling tcpip_init()...\\r\\n");
    sys_sem_t xTcpipDoneSem;
    if (sys_sem_new(&xTcpipDoneSem, 0) != ERR_OK) {
        v${inst}_DbgStage(0xE4U, 1U);
        v${inst}_DbgLog("[${inst}] ERROR: sys_sem_new failed\\r\\n");
        xil_printf("[${inst}] ERROR: sys_sem_new() failed for tcpip_init\\r\\n");
        vTaskDelete(NULL);
        return;
    }
    tcpip_init(v${inst}_TcpipInitDone, &xTcpipDoneSem);
    sys_arch_sem_wait(&xTcpipDoneSem, 0);
    sys_sem_free(&xTcpipDoneSem);
    v${inst}_DbgStage(0x42U, 0U);
    v${inst}_DbgLog("[${inst}] tcpip_init ready; calling xemac_add()...\\r\\n");
    xil_printf("[${inst}] tcpip_init() ready; calling xemac_add(0x%08lx)...\\r\\n",
               (unsigned long)${upper}_EMAC_BASEADDR);

#if ${upper}_USE_DHCP && LWIP_DHCP
    ip4_addr_t zeroIp;
    IP4_ADDR(&zeroIp, 0, 0, 0, 0);
    if (!xemac_add(&xServerNetif, &zeroIp, &zeroIp, &zeroIp, macAddr, (UINTPTR)${upper}_EMAC_BASEADDR)) {
#else
    if (!xemac_add(&xServerNetif, &ipaddr, &nm, &gw, macAddr, (UINTPTR)${upper}_EMAC_BASEADDR)) {
#endif
        v${inst}_DbgStage(0xE4U, 2U);
        v${inst}_DbgLog("[${inst}] ERROR: xemac_add failed (check emio_gmii + MDIO W15/Y14)\\r\\n");
        xil_printf("[${inst}] ERROR: xemac_add() failed for ENET0 EMIO (check emio_gmii + MDIO W15/Y14)\\r\\n");
        vTaskDelete(NULL);
        return;
    }

    netif_set_default(&xServerNetif);
    netif_set_up(&xServerNetif);

    sys_thread_new("xemacif_input", (void (*)(void *))xemacif_input_thread,
                   &xServerNetif, 1024, DEFAULT_THREAD_PRIO);

#if ${upper}_USE_DHCP && LWIP_DHCP
    v${inst}_DbgLog("[${inst}] Starting DHCP client...\\r\\n");
    xil_printf("[${inst}] Starting DHCP client (10s timeout)...\\r\\n");
    dhcp_start(&xServerNetif);
    for (int t = 0; t < 40 && xServerNetif.ip_addr.addr == 0; t++) {
        vTaskDelay(pdMS_TO_TICKS(250));
    }
    if (xServerNetif.ip_addr.addr == 0) {
        v${inst}_DbgLog("[${inst}] DHCP timeout -> Static IP\\r\\n");
        xil_printf("[${inst}] DHCP timeout — falling back to Static IP\\r\\n");
        dhcp_stop(&xServerNetif);
        netif_set_addr(&xServerNetif, &ipaddr, &nm, &gw);
    }
#endif

    v${inst}_DbgStage(0x43U, netif_is_link_up(&xServerNetif) ? 0U : 0x100U);
    v${inst}_DbgLog(netif_is_link_up(&xServerNetif)
        ? "[${inst}] ENET0 network ready (link=UP)\\r\\n"
        : "[${inst}] ENET0 network ready (link=DOWN)\\r\\n");
    xil_printf("[${inst}] EBAZ4205 ENET0 EMIO (IP101GA) network ready (link=%s):\\r\\n",
               netif_is_link_up(&xServerNetif) ? "UP" : "DOWN");
    vPrintIp("IP:",      netif_ip4_addr(&xServerNetif));
    vPrintIp("Netmask:", netif_ip4_netmask(&xServerNetif));
    vPrintIp("Gateway:", netif_ip4_gw(&xServerNetif));

    v${inst}_DbgStage(0x44U, 0U);
    sys_thread_new("${inst}_TcpSrv", v${inst}_TcpServerTask, NULL, 2048, DEFAULT_THREAD_PRIO);
    vTaskDelete(NULL);
}

int ${inst}_Init(void) {
    if (ucNetStarted) return 0;
    ucNetStarted = 1U;
    v${inst}_DbgLog("[${inst}] Init ENET0 EMIO lwIP (${staticIp.join('.')})\\r\\n");
    xil_printf("[${inst}] Init: ENET0 EMIO lwIP (%s, ${staticIp.join('.')}:%d)\\r\\n",
               ${upper}_USE_DHCP ? "DHCP->Static" : "Static", ${upper}_TCP_PORT);
    xTaskCreate(v${inst}_NetworkThread, "${inst}_NetInit", 1024, NULL, 3, NULL);
    return 0;
}

void ${inst}_Step(void) {
    /* Autonomous TCP FFT streaming runs inside v${inst}_TcpServerTask. */
}
`;
        break;
      }

      case 'telemetry_sink':
        summary = 'FreeRTOS UART1 (MIO24/25) Real-Time Telemetry Reporter';
        body = `#include "${hFile}"
#include "xil_printf.h"

extern volatile uint32_t ulIrqCount;

int ${inst}_Init(void) {
    xil_printf("[${inst}] FreeRTOS PS Telemetry active on UART1 (115200 8N1)\\r\\n");
    return 0;
}

void ${inst}_Step(void) {
    static uint32_t tickDiv = 0U;
    if ((++tickDiv % 20U) == 0U) {
        xil_printf("[TELEMETRY] irq=%lu beat=%lu\\r\\n", (unsigned long)ulIrqCount, (unsigned long)tickDiv);
    }
}
`;
        break;

      default:
        summary = `ARM Cortex-A9 FreeRTOS Software Module (${node.type})`;
        body = `#include "${hFile}"

int ${inst}_Init(void) { return 0; }
void ${inst}_Step(void) {}
`;
        break;
    }

    const headerContent = `// ============================================================================
// ZYNQ Programmable Studio — PS FreeRTOS Software Module (${hFile})
// PS Block: ${node.label} (${node.type}) | 0 PL LUTs
// ============================================================================
#ifndef ${guard}
#define ${guard}

#include <stdint.h>

int  ${inst}_Init(void);
void ${inst}_Step(void);

#endif /* ${guard} */
`;

    return {
      headerFilename: hFile,
      sourceFilename: cFile,
      driverSummary: summary,
      headerContent,
      sourceContent: body,
      initCall,
      pollCall,
    };
  }

  // ==================== CUSTOM AXI4-LITE PL RTL BLOCKS ====================
  if (hasCustomRtlAxiLite(node.type)) {
    switch (node.type) {
      case 'sdr_ddc':
        return buildAxiLiteRtlDriver(
          inst,
          node,
          'NCO 32-bit Phase Tuning Word',
          'CIC Decimation Factor',
          `void     ${inst}_SetNcoWord(${inst}_Drv_t *Inst, uint32_t PhaseWord, uint16_t Decim);\n`,
          `\nvoid ${inst}_SetNcoWord(${inst}_Drv_t *Inst, uint32_t PhaseWord, uint16_t Decim) {\n    ${inst}_Configure(Inst, PhaseWord, (uint32_t)Decim);\n}\n`,
          '0x0C000000U',
          '64U',
          'AXI4-Lite SDR DDC Driver (NCO tuning + Decimation + Output Beat Telemetry)'
        );

      case 'sdr_duc':
        return buildAxiLiteRtlDriver(
          inst,
          node,
          'TX LO 32-bit Phase Word',
          'Q15 Output RF Gain',
          `void     ${inst}_SetTxFreq(${inst}_Drv_t *Inst, uint32_t LoPhaseWord, uint16_t GainQ15);\n`,
          `\nvoid ${inst}_SetTxFreq(${inst}_Drv_t *Inst, uint32_t LoPhaseWord, uint16_t GainQ15) {\n    ${inst}_Configure(Inst, LoPhaseWord, (uint32_t)GainQ15);\n}\n`,
          '0x14000000U',
          '0x4000U',
          'AXI4-Lite SDR DUC Driver (TX LO tuning + RF Gain)'
        );

      case 'agc_rssi':
        return buildAxiLiteRtlDriver(
          inst,
          node,
          'Target Envelope Setpoint',
          'Reserved',
          `uint32_t ${inst}_GetRssiLevel(${inst}_Drv_t *Inst);\n`,
          `\nuint32_t ${inst}_GetRssiLevel(${inst}_Drv_t *Inst) {\n    return ${inst}_ReadStatus(Inst) & 0x00FFFFFFU;\n}\n`,
          '0x2000U',
          '0U',
          'AXI4-Lite Digital AGC & Live RSSI Envelope Reader'
        );

      case 'math_gain':
        return buildAxiLiteRtlDriver(
          inst,
          node,
          'Q15 Scale Factor',
          'Reserved',
          `void     ${inst}_SetGainQ15(${inst}_Drv_t *Inst, int16_t GainQ15);\n`,
          `\nvoid ${inst}_SetGainQ15(${inst}_Drv_t *Inst, int16_t GainQ15) {\n    ${inst}_Configure(Inst, (uint32_t)(uint16_t)GainQ15, 0U);\n}\n`,
          '0x4000U',
          '0U',
          'AXI4-Lite Q15 Fixed-Point Programmable Gain Driver'
        );

      case 'iir_biquad':
        return buildAxiLiteRtlDriver(
          inst,
          node,
          'Feedforward b0 (Q15)',
          'Feedback a1 (Q15)',
          `void     ${inst}_SetCoeffs(${inst}_Drv_t *Inst, int16_t b0, int16_t a1);\n`,
          `\nvoid ${inst}_SetCoeffs(${inst}_Drv_t *Inst, int16_t b0, int16_t a1) {\n    ${inst}_Configure(Inst, (uint32_t)(uint16_t)b0, (uint32_t)(uint16_t)a1);\n}\n`,
          '0x4000U',
          '0x4000U',
          'AXI4-Lite 2nd-Order Biquad IIR Coefficient Driver'
        );

      case 'vga_sync':
        return buildAxiLiteRtlDriver(
          inst,
          node,
          'Active Line Width (Pixels)',
          'Active Frame Height (Lines)',
          `void     ${inst}_SetResolution(${inst}_Drv_t *Inst, uint16_t Width, uint16_t Height);\n`,
          `\nvoid ${inst}_SetResolution(${inst}_Drv_t *Inst, uint16_t Width, uint16_t Height) {\n    ${inst}_Configure(Inst, (uint32_t)Width, (uint32_t)Height);\n}\n`,
          '1280U',
          '720U',
          'AXI4-Lite Video Timing Resolution & Frame Counter Driver'
        );

      case 'csc_rgb_yuv':
        return buildAxiLiteRtlDriver(
          inst,
          node,
          'Conversion Mode (1=RGB->YCbCr, 0=Bypass)',
          'Reserved',
          `void     ${inst}_SetMode(${inst}_Drv_t *Inst, uint8_t EnableCsc);\n`,
          `\nvoid ${inst}_SetMode(${inst}_Drv_t *Inst, uint8_t EnableCsc) {\n    ${inst}_Configure(Inst, EnableCsc ? 1U : 0U, 0U);\n}\n`,
          '1U',
          '0U',
          'AXI4-Lite BT.601 RGB888 <-> YCbCr Color Space Converter Driver'
        );

      case 'sobel_video':
        return buildAxiLiteRtlDriver(
          inst,
          node,
          'Edge Gradient Threshold (0..255)',
          'Reserved',
          `void     ${inst}_SetThreshold(${inst}_Drv_t *Inst, uint8_t Threshold);\n`,
          `\nvoid ${inst}_SetThreshold(${inst}_Drv_t *Inst, uint8_t Threshold) {\n    ${inst}_Configure(Inst, (uint32_t)Threshold, 0U);\n}\n`,
          '24U',
          '0U',
          'AXI4-Lite Sobel 3x3 Edge Threshold & Pixel Counter Driver'
        );

      case 'audio_mixer':
        return buildAxiLiteRtlDriver(
          inst,
          node,
          'Left Volume (Q15)',
          'Right Volume (Q15)',
          `void     ${inst}_SetStereoVolume(${inst}_Drv_t *Inst, uint16_t LeftQ15, uint16_t RightQ15);\n`,
          `\nvoid ${inst}_SetStereoVolume(${inst}_Drv_t *Inst, uint16_t LeftQ15, uint16_t RightQ15) {\n    ${inst}_Configure(Inst, LeftQ15, RightQ15);\n}\n`,
          '0x4000U',
          '0x4000U',
          'AXI4-Lite Stereo Audio Volume & Peak Meter Driver'
        );

      case 'viterbi_fec':
        return buildAxiLiteRtlDriver(
          inst,
          node,
          'Constraint Length K (7)',
          'Decoder Mode (0=Hard, 1=Soft)',
          `uint32_t ${inst}_GetDecodedSymbols(${inst}_Drv_t *Inst);\nuint16_t ${inst}_GetErrorMetric(${inst}_Drv_t *Inst);\n`,
          `\nuint32_t ${inst}_GetDecodedSymbols(${inst}_Drv_t *Inst) {\n    return ${inst}_ReadStatus(Inst) & 0xFFFFU;\n}\nuint16_t ${inst}_GetErrorMetric(${inst}_Drv_t *Inst) {\n    return (uint16_t)((${inst}_ReadStatus(Inst) >> 16) & 0xFFFFU);\n}\n`,
          '7U',
          '0U',
          'AXI4-Lite K=7 Rate 1/2 Viterbi FEC Symbol & Branch-Error Driver'
        );

      case 'axi_pwm':
        return {
          headerFilename: hFile,
          sourceFilename: cFile,
          driverSummary: 'AXI4-Lite 6-Channel PWM Duty & Period Driver',
          headerContent: `#ifndef DRV_${upper}_H
#define DRV_${upper}_H

#include <stdint.h>
#include "xil_io.h"
#include "xparameters.h"

#ifndef XPAR_${upper}_BASEADDR
#ifdef XPAR_${upper}_S_AXI_BASEADDR
#define XPAR_${upper}_BASEADDR XPAR_${upper}_S_AXI_BASEADDR
#else
#define XPAR_${upper}_BASEADDR ${baseAddr}U
#endif
#endif

typedef struct {
    uintptr_t BaseAddr;
    uint16_t  PeriodCycles;
} ${inst}_Drv_t;

int  ${inst}_Init(${inst}_Drv_t *Inst, uintptr_t BaseAddr, uint16_t PeriodCycles);
void ${inst}_SetDuty(${inst}_Drv_t *Inst, uint8_t Channel, uint16_t DutyTicks);
uint32_t ${inst}_ReadStatus(${inst}_Drv_t *Inst);

#endif
`,
          sourceContent: `#include "${hFile}"

int ${inst}_Init(${inst}_Drv_t *Inst, uintptr_t BaseAddr, uint16_t PeriodCycles) {
    if (!Inst) return -1;
    Inst->BaseAddr     = BaseAddr ? BaseAddr : (uintptr_t)XPAR_${upper}_BASEADDR;
    Inst->PeriodCycles = PeriodCycles ? PeriodCycles : 20000U;
    Xil_Out32(Inst->BaseAddr + 0x18U, Inst->PeriodCycles);
    for (uint32_t ch = 0; ch < 6U; ch++) {
        Xil_Out32(Inst->BaseAddr + (ch * 4U), 1500U);
    }
    Xil_Out32(Inst->BaseAddr + 0x1CU, 1U);
    return 0;
}

void ${inst}_SetDuty(${inst}_Drv_t *Inst, uint8_t Channel, uint16_t DutyTicks) {
    if (!Inst || Channel >= 6U) return;
    Xil_Out32(Inst->BaseAddr + ((uint32_t)Channel * 4U), DutyTicks);
}

uint32_t ${inst}_ReadStatus(${inst}_Drv_t *Inst) {
    return Inst ? Xil_In32(Inst->BaseAddr + 0x1CU) : 0U;
}
`,
          initCall: `${inst}_Init(&x${inst}, XPAR_${upper}_BASEADDR, 20000U);`,
          pollCall: `${inst}_ReadStatus(&x${inst});`,
        };

      case 'adc_capture': {
        const frameLastIdx = Math.max(255, Number(ctx.fftSize || 1024) - 1);
        return buildAxiLiteRtlDriver(
          inst,
          node,
          'DMA Packet Length (Samples - 1)',
          'Reserved',
          `uint8_t  ${inst}_HasOverflow(${inst}_Drv_t *Inst);\nvoid     ${inst}_ClearOverflow(${inst}_Drv_t *Inst);\nuint32_t ${inst}_GetSampleCount(${inst}_Drv_t *Inst);\n`,
          `\nuint8_t ${inst}_HasOverflow(${inst}_Drv_t *Inst) {\n    return (uint8_t)((${inst}_ReadStatus(Inst) >> 31) & 0x1U);\n}\nvoid ${inst}_ClearOverflow(${inst}_Drv_t *Inst) {\n    if (!Inst || !Inst->BaseAddr) return;\n    uint32_t ctrl = Xil_In32(Inst->BaseAddr + ${upper}_REG_CTRL_OFFSET);\n    Xil_Out32(Inst->BaseAddr + ${upper}_REG_CTRL_OFFSET, ctrl | 0x08U);\n    Xil_Out32(Inst->BaseAddr + ${upper}_REG_CTRL_OFFSET, ctrl & ~0x08U);\n}\nuint32_t ${inst}_GetSampleCount(${inst}_Drv_t *Inst) {\n    return ${inst}_ReadStatus(Inst) & 0x7FFFFFFFU;\n}\n`,
          `${frameLastIdx}U`,
          '0U',
          'AXI4-Lite AD9226 12-bit Parallel ADC Driver (Offset-Binary + OTR + Frame Sync)',
          '0x00000005U' /* bit0: enable, bit2: AD9226 offset-binary MSB invert */
        );
      }

      case 'tdm_audio':
        return buildAxiLiteRtlDriver(
          inst,
          node,
          'Active Slot Mask (Bit 0..7)',
          'BCLK Clock Divider Half-Period',
          `void     ${inst}_SetSlotMask(${inst}_Drv_t *Inst, uint8_t SlotMask, uint8_t BclkDiv);\n`,
          `\nvoid ${inst}_SetSlotMask(${inst}_Drv_t *Inst, uint8_t SlotMask, uint8_t BclkDiv) {\n    ${inst}_Configure(Inst, (uint32_t)SlotMask, (uint32_t)BclkDiv);\n}\n`,
          '0x000000FFU',
          '4U',
          'AXI4-Lite 8-Channel Serial TDM Audio Driver (SDATA + BCLK + FSYNC)'
        );

      default:
        return buildAxiLiteRtlDriver(
          inst,
          node,
          'Primary Config Register (CFG0)',
          'Secondary Config Register (CFG1)',
          '',
          '',
          '1023U',
          '0U',
          `AXI4-Lite Control & Telemetry Driver for rtl/${node.type}`
        );
    }
  }

  // ==================== XILINX CATALOG IP PL BLOCKS ====================
  switch (node.type) {
    case 'dma_controller':
      return {
        headerFilename: hFile,
        sourceFilename: cFile,
        driverSummary: 'Xilinx XAxiDma S2MM Simple Transfer + IRQ Ack Driver',
        headerContent: `#ifndef DRV_${upper}_H
#define DRV_${upper}_H

#include <stdint.h>
#include "xaxidma.h"
#include "xil_cache.h"
#include "xparameters.h"

#ifndef XPAR_${upper}_BASEADDR
#define XPAR_${upper}_BASEADDR ${baseAddr}U
#endif

typedef struct {
    XAxiDma   DmaInst;
    uintptr_t CmaDstAddr;
    uint32_t  TransferBytes;
    uint8_t   Ready;
} ${inst}_Drv_t;

int  ${inst}_Init(${inst}_Drv_t *Inst, uintptr_t CmaDstAddr, uint32_t Bytes);
int  ${inst}_StartS2MM(${inst}_Drv_t *Inst);
void ${inst}_AckIrq(${inst}_Drv_t *Inst);

#endif
`,
        sourceContent: `#include "${hFile}"

int ${inst}_Init(${inst}_Drv_t *Inst, uintptr_t CmaDstAddr, uint32_t Bytes) {
    if (!Inst) return -1;
    Inst->CmaDstAddr    = CmaDstAddr;
    Inst->TransferBytes = Bytes ? Bytes : 65536U;
    Inst->Ready         = 0U;
    XAxiDma_Config *cfg = NULL;
#if defined(SDT)
    cfg = XAxiDma_LookupConfig((UINTPTR)XPAR_${upper}_BASEADDR);
#elif defined(XPAR_${upper}_DEVICE_ID)
    cfg = XAxiDma_LookupConfig(XPAR_${upper}_DEVICE_ID);
#elif defined(XPAR_AXIDMA_0_DEVICE_ID)
    cfg = XAxiDma_LookupConfig(XPAR_AXIDMA_0_DEVICE_ID);
#endif
    if (cfg && XAxiDma_CfgInitialize(&Inst->DmaInst, cfg) == XST_SUCCESS) {
        XAxiDma_IntrDisable(&Inst->DmaInst, XAXIDMA_IRQ_ALL_MASK, XAXIDMA_DMA_TO_DEVICE);
        XAxiDma_IntrEnable(&Inst->DmaInst, XAXIDMA_IRQ_IOC_MASK, XAXIDMA_DEVICE_TO_DMA);
        Inst->Ready = 1U;
        return 0;
    }
    return -1;
}

int ${inst}_StartS2MM(${inst}_Drv_t *Inst) {
    if (!Inst || !Inst->Ready) return -1;
    if (XAxiDma_Busy(&Inst->DmaInst, XAXIDMA_DEVICE_TO_DMA)) return 0;
    Xil_DCacheInvalidateRange(Inst->CmaDstAddr, Inst->TransferBytes);
    return (XAxiDma_SimpleTransfer(&Inst->DmaInst, Inst->CmaDstAddr, Inst->TransferBytes, XAXIDMA_DEVICE_TO_DMA) == XST_SUCCESS) ? 0 : -1;
}

void ${inst}_AckIrq(${inst}_Drv_t *Inst) {
    if (!Inst || !Inst->Ready) return;
    uint32_t irqStatus = XAxiDma_IntrGetIrq(&Inst->DmaInst, XAXIDMA_DEVICE_TO_DMA);
    XAxiDma_IntrAckIrq(&Inst->DmaInst, irqStatus, XAXIDMA_DEVICE_TO_DMA);
}
`,
        initCall: `${inst}_Init(&x${inst}, (uintptr_t)CMA_MEM_BASE, DMA_BUF_BYTES);`,
        pollCall: `${inst}_StartS2MM(&x${inst});`,
        irqAckCall: `${inst}_AckIrq(&x${inst});`,
      };

    case 'axi_vdma':
      return {
        headerFilename: hFile,
        sourceFilename: cFile,
        driverSummary: 'Xilinx XAxiVdma 720p32 Triple Framebuffer S2MM/MM2S Driver',
        headerContent: `#ifndef DRV_${upper}_H
#define DRV_${upper}_H
#include <stdint.h>
#include "xaxivdma.h"
#include "xparameters.h"

typedef struct {
    XAxiVdma  Vdma;
    uintptr_t FrameBase;
    uint8_t   Ready;
} ${inst}_Drv_t;

int  ${inst}_Init(${inst}_Drv_t *Inst, uintptr_t FrameBase);
void ${inst}_AckIrq(${inst}_Drv_t *Inst);
#endif
`,
        sourceContent: `#include "${hFile}"

int ${inst}_Init(${inst}_Drv_t *Inst, uintptr_t FrameBase) {
    if (!Inst) return -1;
    Inst->FrameBase = FrameBase;
    Inst->Ready     = 0U;
    XAxiVdma_Config *cfg = NULL;
#ifdef XPAR_${upper}_DEVICE_ID
    cfg = XAxiVdma_LookupConfig(XPAR_${upper}_DEVICE_ID);
#elif defined(XPAR_AXIVDMA_0_DEVICE_ID)
    cfg = XAxiVdma_LookupConfig(XPAR_AXIVDMA_0_DEVICE_ID);
#endif
    if (cfg && XAxiVdma_CfgInitialize(&Inst->Vdma, cfg, cfg->BaseAddress) == XST_SUCCESS) {
        XAxiVdma_DmaSetup dmaCfg;
        dmaCfg.VertSizeInput      = 720;
        dmaCfg.HoriSizeInput      = 1280 * 4;
        dmaCfg.Stride             = 1280 * 4;
        dmaCfg.FrameDelay         = 0;
        dmaCfg.EnableCircularBuf  = 1;
        dmaCfg.EnableSync         = 0;
        dmaCfg.PointNum           = 0;
        dmaCfg.EnableFrameCounter = 0;
        dmaCfg.FixedFrameStoreAddr = 0;
        uintptr_t frameAddrs[3] = {
            FrameBase,
            FrameBase + (1280U * 720U * 4U),
            FrameBase + (2U * 1280U * 720U * 4U)
        };
        if (cfg->HasMm2S) {
            XAxiVdma_DmaConfig(&Inst->Vdma, XAXIVDMA_READ, &dmaCfg);
            XAxiVdma_DmaSetBufferAddr(&Inst->Vdma, XAXIVDMA_READ, (UINTPTR *)frameAddrs);
            XAxiVdma_DmaStart(&Inst->Vdma, XAXIVDMA_READ);
        }
        if (cfg->HasS2Mm) {
            XAxiVdma_DmaConfig(&Inst->Vdma, XAXIVDMA_WRITE, &dmaCfg);
            XAxiVdma_DmaSetBufferAddr(&Inst->Vdma, XAXIVDMA_WRITE, (UINTPTR *)frameAddrs);
            XAxiVdma_DmaStart(&Inst->Vdma, XAXIVDMA_WRITE);
        }
        Inst->Ready = 1U;
        return 0;
    }
    return -1;
}

void ${inst}_AckIrq(${inst}_Drv_t *Inst) {
    if (!Inst || !Inst->Ready) return;
    if (Inst->Vdma.HasMm2S) XAxiVdma_IntrClear(&Inst->Vdma, XAXIVDMA_IXR_ALL_MASK, XAXIVDMA_READ);
    if (Inst->Vdma.HasS2Mm) XAxiVdma_IntrClear(&Inst->Vdma, XAXIVDMA_IXR_ALL_MASK, XAXIVDMA_WRITE);
}
`,
        initCall: `${inst}_Init(&x${inst}, (uintptr_t)CMA_MEM_BASE);`,
        pollCall: '',
        irqAckCall: `${inst}_AckIrq(&x${inst});`,
      };

    case 'xadc_wiz':
      return {
        headerFilename: hFile,
        sourceFilename: cFile,
        driverSummary: 'Xilinx XSysMon Zynq Die Temperature & VCCINT Reader',
        headerContent: `#ifndef DRV_${upper}_H
#define DRV_${upper}_H
#include <stdint.h>
#include "xsysmon.h"
#include "xparameters.h"

typedef struct {
    XSysMon SysMon;
    int32_t TempMilliC;
    uint8_t Ready;
} ${inst}_Drv_t;

int     ${inst}_Init(${inst}_Drv_t *Inst);
int32_t ${inst}_ReadTempMilliC(${inst}_Drv_t *Inst);
#endif
`,
        sourceContent: `#include "${hFile}"

int ${inst}_Init(${inst}_Drv_t *Inst) {
    if (!Inst) return -1;
    Inst->TempMilliC = 0;
    Inst->Ready      = 0U;
    XSysMon_Config *cfg = NULL;
#ifdef XPAR_${upper}_DEVICE_ID
    cfg = XSysMon_LookupConfig(XPAR_${upper}_DEVICE_ID);
#elif defined(XPAR_SYSMON_0_DEVICE_ID)
    cfg = XSysMon_LookupConfig(XPAR_SYSMON_0_DEVICE_ID);
#endif
    if (cfg && XSysMon_CfgInitialize(&Inst->SysMon, cfg, cfg->BaseAddress) == XST_SUCCESS) {
        XSysMon_SetSequencerMode(&Inst->SysMon, XSM_SEQ_MODE_SAFE);
        Inst->Ready = 1U;
        return 0;
    }
    return -1;
}

int32_t ${inst}_ReadTempMilliC(${inst}_Drv_t *Inst) {
    if (!Inst || !Inst->Ready) return 0;
    uint16_t raw = XSysMon_GetAdcData(&Inst->SysMon, XSM_CH_TEMP);
    Inst->TempMilliC = (int32_t)(XSysMon_RawToTemperature(raw) * 1000.0f);
    return Inst->TempMilliC;
}
`,
        initCall: `${inst}_Init(&x${inst});`,
        pollCall: `${inst}_ReadTempMilliC(&x${inst});`,
      };

    case 'axi_iic':
      return {
        headerFilename: hFile,
        sourceFilename: cFile,
        driverSummary: 'Xilinx XIic PL Fast-Mode I2C Master Driver',
        headerContent: `#ifndef DRV_${upper}_H\n#define DRV_${upper}_H\n#include <stdint.h>\n#include "xiic.h"\n#include "xparameters.h"\ntypedef struct { XIic Iic; uint8_t Ready; } ${inst}_Drv_t;\nint ${inst}_Init(${inst}_Drv_t *Inst);\n#endif\n`,
        sourceContent: `#include "${hFile}"\nint ${inst}_Init(${inst}_Drv_t *Inst) {\n    if (!Inst) return -1;\n    Inst->Ready = 0U;\n#ifdef XPAR_${upper}_DEVICE_ID\n    if (XIic_Initialize(&Inst->Iic, XPAR_${upper}_DEVICE_ID) == XST_SUCCESS) { Inst->Ready = 1U; return 0; }\n#elif defined(XPAR_IIC_0_DEVICE_ID)\n    if (XIic_Initialize(&Inst->Iic, XPAR_IIC_0_DEVICE_ID) == XST_SUCCESS) { Inst->Ready = 1U; return 0; }\n#endif\n    return -1;\n}\n`,
        initCall: `${inst}_Init(&x${inst});`,
        pollCall: '',
      };

    case 'axi_qspi':
      return {
        headerFilename: hFile,
        sourceFilename: cFile,
        driverSummary: 'Xilinx XSpi PL Quad-SPI Master Driver',
        headerContent: `#ifndef DRV_${upper}_H\n#define DRV_${upper}_H\n#include <stdint.h>\n#include "xspi.h"\n#include "xparameters.h"\ntypedef struct { XSpi Spi; uint8_t Ready; } ${inst}_Drv_t;\nint ${inst}_Init(${inst}_Drv_t *Inst);\n#endif\n`,
        sourceContent: `#include "${hFile}"\nint ${inst}_Init(${inst}_Drv_t *Inst) {\n    if (!Inst) return -1;\n    Inst->Ready = 0U;\n#ifdef XPAR_${upper}_DEVICE_ID\n    if (XSpi_Initialize(&Inst->Spi, XPAR_${upper}_DEVICE_ID) == XST_SUCCESS) { Inst->Ready = 1U; return 0; }\n#elif defined(XPAR_SPI_0_DEVICE_ID)\n    if (XSpi_Initialize(&Inst->Spi, XPAR_SPI_0_DEVICE_ID) == XST_SUCCESS) { Inst->Ready = 1U; return 0; }\n#endif\n    return -1;\n}\n`,
        initCall: `${inst}_Init(&x${inst});`,
        pollCall: '',
      };

    case 'axi_uartlite':
      return {
        headerFilename: hFile,
        sourceFilename: cFile,
        driverSummary: 'Xilinx XUartLite PL High-Speed UART Driver',
        headerContent: `#ifndef DRV_${upper}_H\n#define DRV_${upper}_H\n#include <stdint.h>\n#include "xuartlite.h"\n#include "xparameters.h"\ntypedef struct { XUartLite Uart; uint8_t Ready; } ${inst}_Drv_t;\nint ${inst}_Init(${inst}_Drv_t *Inst);\n#endif\n`,
        sourceContent: `#include "${hFile}"\nint ${inst}_Init(${inst}_Drv_t *Inst) {\n    if (!Inst) return -1;\n    Inst->Ready = 0U;\n#ifdef XPAR_${upper}_DEVICE_ID\n    if (XUartLite_Initialize(&Inst->Uart, XPAR_${upper}_DEVICE_ID) == XST_SUCCESS) { Inst->Ready = 1U; return 0; }\n#elif defined(XPAR_UARTLITE_0_DEVICE_ID)\n    if (XUartLite_Initialize(&Inst->Uart, XPAR_UARTLITE_0_DEVICE_ID) == XST_SUCCESS) { Inst->Ready = 1U; return 0; }\n#endif\n    return -1;\n}\n`,
        initCall: `${inst}_Init(&x${inst});`,
        pollCall: '',
      };

    case 'gpio_pin':
      return {
        headerFilename: hFile,
        sourceFilename: cFile,
        driverSummary: 'Xilinx XGpio PL Pin Read/Write Driver (SDT + Classic Vitis compatible)',
        headerContent: `#ifndef DRV_${upper}_H\n#define DRV_${upper}_H\n#include <stdint.h>\n#include "xgpio.h"\n#include "xil_io.h"\n#include "xparameters.h"\n#ifndef XPAR_${upper}_BASEADDR\n#define XPAR_${upper}_BASEADDR ${baseAddr}U\n#endif\ntypedef struct { XGpio Gpio; uintptr_t BaseAddr; uint8_t Ready; } ${inst}_Drv_t;\nint ${inst}_Init(${inst}_Drv_t *Inst);\nvoid ${inst}_Write(${inst}_Drv_t *Inst, uint32_t Mask);\n#endif\n`,
        sourceContent: `#include "${hFile}"\nint ${inst}_Init(${inst}_Drv_t *Inst) {\n    if (!Inst) return -1;\n    Inst->Ready = 0U;\n    Inst->BaseAddr = (uintptr_t)XPAR_${upper}_BASEADDR;\n#if defined(SDT)\n    if (XGpio_Initialize(&Inst->Gpio, (UINTPTR)Inst->BaseAddr) == XST_SUCCESS) {\n        XGpio_SetDataDirection(&Inst->Gpio, 1U, 0x00U);\n        Inst->Ready = 1U;\n        return 0;\n    }\n#elif defined(XPAR_${upper}_DEVICE_ID)\n    if (XGpio_Initialize(&Inst->Gpio, XPAR_${upper}_DEVICE_ID) == XST_SUCCESS) {\n        XGpio_SetDataDirection(&Inst->Gpio, 1U, 0x00U);\n        Inst->Ready = 1U;\n        return 0;\n    }\n#elif defined(XPAR_GPIO_0_DEVICE_ID)\n    if (XGpio_Initialize(&Inst->Gpio, XPAR_GPIO_0_DEVICE_ID) == XST_SUCCESS) {\n        XGpio_SetDataDirection(&Inst->Gpio, 1U, 0x00U);\n        Inst->Ready = 1U;\n        return 0;\n    }\n#endif\n    Xil_Out32(Inst->BaseAddr + 0x04U, 0x00U);\n    return 0;\n}\nvoid ${inst}_Write(${inst}_Drv_t *Inst, uint32_t Mask) {\n    if (!Inst) return;\n    if (Inst->Ready) {\n        XGpio_DiscreteWrite(&Inst->Gpio, 1U, Mask);\n    } else if (Inst->BaseAddr) {\n        Xil_Out32(Inst->BaseAddr + 0x00U, Mask);\n    }\n}\n`,
        initCall: `${inst}_Init(&x${inst});`,
        pollCall: `${inst}_Write(&x${inst}, (ulIrqCount & 0x1U));`,
      };

    case 'i2s_rx':
      return {
        headerFilename: hFile,
        sourceFilename: cFile,
        driverSummary: 'Xilinx i2s_receiver:1.0 Master Clock Divider & Stream Capture Driver',
        headerContent: `#ifndef DRV_${upper}_H\n#define DRV_${upper}_H\n#include <stdint.h>\n#include "xil_io.h"\n#include "xparameters.h"\n#ifndef XPAR_${upper}_BASEADDR\n#define XPAR_${upper}_BASEADDR ${baseAddr}U\n#endif\ntypedef struct { uintptr_t BaseAddr; uint8_t Ready; } ${inst}_Drv_t;\nint ${inst}_Init(${inst}_Drv_t *Inst, uintptr_t BaseAddr);\n#endif\n`,
        sourceContent: `#include "${hFile}"\nint ${inst}_Init(${inst}_Drv_t *Inst, uintptr_t BaseAddr) {\n    if (!Inst) return -1;\n    Inst->BaseAddr = BaseAddr ? BaseAddr : (uintptr_t)XPAR_${upper}_BASEADDR;\n    Xil_Out32(Inst->BaseAddr + 0x20U, 0x04U); /* MCLK/SCLK divider */\n    Xil_Out32(Inst->BaseAddr + 0x08U, 0x01U); /* Enable I2S RX core */\n    Inst->Ready = 1U;\n    return 0;\n}\n`,
        initCall: `${inst}_Init(&x${inst}, XPAR_${upper}_BASEADDR);`,
        pollCall: '',
      };

    case 'i2s_tx':
      return {
        headerFilename: hFile,
        sourceFilename: cFile,
        driverSummary: 'Xilinx i2s_transmitter:1.0 Master Clock Divider & Stream Playback Driver',
        headerContent: `#ifndef DRV_${upper}_H\n#define DRV_${upper}_H\n#include <stdint.h>\n#include "xil_io.h"\n#include "xparameters.h"\n#ifndef XPAR_${upper}_BASEADDR\n#define XPAR_${upper}_BASEADDR ${baseAddr}U\n#endif\ntypedef struct { uintptr_t BaseAddr; uint8_t Ready; } ${inst}_Drv_t;\nint ${inst}_Init(${inst}_Drv_t *Inst, uintptr_t BaseAddr);\n#endif\n`,
        sourceContent: `#include "${hFile}"\nint ${inst}_Init(${inst}_Drv_t *Inst, uintptr_t BaseAddr) {\n    if (!Inst) return -1;\n    Inst->BaseAddr = BaseAddr ? BaseAddr : (uintptr_t)XPAR_${upper}_BASEADDR;\n    Xil_Out32(Inst->BaseAddr + 0x20U, 0x04U); /* MCLK/SCLK divider */\n    Xil_Out32(Inst->BaseAddr + 0x08U, 0x01U); /* Enable I2S TX core */\n    Inst->Ready = 1U;\n    return 0;\n}\n`,
        initCall: `${inst}_Init(&x${inst}, XPAR_${upper}_BASEADDR);`,
        pollCall: '',
      };

    default: {
      const hasAddr = Boolean(node.config?.baseAddress);
      return {
        headerFilename: hFile,
        sourceFilename: cFile,
        driverSummary: hasAddr
          ? `Vitis MMIO & Stream Interface Driver (${baseAddr})`
          : `PL Datapath Companion Header (${node.type})`,
        headerContent: `#ifndef DRV_${upper}_H
#define DRV_${upper}_H

#include <stdint.h>
#include "xil_io.h"
#include "xparameters.h"

#define ${upper}_CLOCK_MHZ ${Number(node.config?.clockFreqMhz || 100)}U
${hasAddr ? `#ifndef XPAR_${upper}_BASEADDR\n#define XPAR_${upper}_BASEADDR ${baseAddr}U\n#endif\n` : ''}
typedef struct {
    uintptr_t BaseAddr;
    uint8_t   Initialized;
} ${inst}_Drv_t;

int ${inst}_Init(${inst}_Drv_t *Inst);

#endif
`,
        sourceContent: `#include "${hFile}"

int ${inst}_Init(${inst}_Drv_t *Inst) {
    if (!Inst) return -1;
    Inst->BaseAddr    = ${hasAddr ? `(uintptr_t)XPAR_${upper}_BASEADDR` : '0U'};
    Inst->Initialized = 1U;
    return 0;
}
`,
        initCall: `${inst}_Init(&x${inst});`,
        pollCall: '',
      };
    }
  }
}

export function generateDriverAndBundleCollection(
  _project: ProjectRecord,
  nodes: SchematicNode[],
  _pins: PinMapping[]
): {
  driverFiles: DriverSourceFile[];
  blockBundles: BlockImplementationBundle[];
  plInitLines: string[];
  plPollLines: string[];
  psInitLines: string[];
  psStepLines: string[];
  irqAckLines: string[];
  driverDecls: string[];
  driverIncludes: string[];
} {
  const driverFiles: DriverSourceFile[] = [];
  const blockBundles: BlockImplementationBundle[] = [];
  const plInitLines: string[] = [];
  const plPollLines: string[] = [];
  const psInitLines: string[] = [];
  const psStepLines: string[] = [];
  const irqAckLines: string[] = [];
  const driverDecls: string[] = [];
  const driverIncludes: string[] = [];
  const seenFiles = new Set<string>();
  const hasPsGpioBlink = nodes.some((n) => n.type === 'ps_gpio_blink');
  const firstGpioBaseAddr = nodes.find((n) => n.type === 'gpio_pin')?.config?.baseAddress;
  const plFftNode = nodes.find((n) => n.type === 'fft_pl_ip');
  const psFftNode = nodes.find((n) => n.type === 'fft_dsp');
  const memNode = nodes.find((n) => n.type === 'memory_cma' || n.type === 'ps_framebuf');
  const clkNode = nodes.find((n) => n.type === 'clock_gen');
  const drvCtx: DriverGenContext = {
    gpioBaseAddr: firstGpioBaseAddr,
    fftSize: Number(plFftNode?.config?.fftSize || psFftNode?.config?.fftSize || 1024),
    hasPlFft: Boolean(plFftNode),
    cmaBaseAddr: extractHexAddr(memNode?.config?.baseAddress || psFftNode?.config?.dmaHeap, '0x08000000'),
    sampleRateHz: Math.round((Number(clkNode?.config?.clockFreqMhz ?? _project.clockFreqMhz) || 50) * 1_000_000),
  };

  for (const node of nodes) {
    const inst = sanitizeId(node.instanceName || node.label);
    const domain = getNodeDomain(node);
    const hw = getHardwareViewForNode(node);
    const drv = generateBlockDriver(node, drvCtx);

    blockBundles.push({
      nodeId: node.id,
      instanceName: inst,
      label: node.label,
      nodeType: node.type,
      domain,
      hwKind: hw.hwKind,
      hwFilename: hw.hwFilename,
      hwSummary: hw.hwSummary,
      hwCode: hw.hwCode,
      driverHeaderFilename: drv.headerFilename,
      driverSourceFilename: drv.sourceFilename,
      driverSummary: drv.driverSummary,
      driverHeaderCode: drv.headerContent,
      driverSourceCode: drv.sourceContent,
      axiBaseAddress: node.config?.baseAddress ? String(node.config.baseAddress) : undefined,
    });

    if (!seenFiles.has(drv.sourceFilename)) {
      seenFiles.add(drv.sourceFilename);
      driverFiles.push({
        filename: drv.sourceFilename,
        headerFilename: drv.headerFilename,
        instanceName: inst,
        nodeId: node.id,
        nodeType: node.type,
        headerContent: drv.headerContent,
        sourceContent: drv.sourceContent,
      });
      driverIncludes.push(`#include "drivers/${drv.headerFilename}"`);
      if (domain === 'pl') {
        driverDecls.push(`${inst}_Drv_t x${inst};`);
        if (drv.initCall) plInitLines.push(`    ${drv.initCall}`);
        if (drv.pollCall && !(hasPsGpioBlink && node.type === 'gpio_pin')) {
          plPollLines.push(`        ${drv.pollCall}`);
        }
        if (drv.irqAckCall) irqAckLines.push(`    ${drv.irqAckCall}`);
      } else {
        if (drv.initCall) psInitLines.push(`    ${drv.initCall}`);
        if (drv.pollCall) psStepLines.push(`        ${drv.pollCall}`);
      }
    }
  }

  return {
    driverFiles,
    blockBundles,
    plInitLines,
    plPollLines,
    psInitLines,
    psStepLines,
    irqAckLines,
    driverDecls,
    driverIncludes,
  };
}
