export type SignalType =
  | 'clock'
  | 'axi_stream'
  | 'axi_mm'
  | 'analog_lvds'
  | 'irq'
  | 'gpio'
  | 'control';

export type NodeDomain = 'pl' | 'ps';

export type NodeHeaderTone = 'blue' | 'green' | 'yellow' | 'slate';

export type NodeCategory =
  | 'clock'
  | 'capture'
  | 'dsp'
  | 'sdr'
  | 'audio'
  | 'video'
  | 'network'
  | 'peripheral'
  | 'dma'
  | 'memory'
  | 'io'
  | 'ip'
  | 'sink';

export interface PinPort {
  id: string;
  label: string;
  side: 'left' | 'right' | 'top' | 'bottom';
  direction: 'in' | 'out' | 'inout';
  signalType: SignalType;
}

export interface SchematicNode {
  id: string;
  type: string;
  domain?: NodeDomain; // 'pl' = FPGA Bitstream dependency, 'ps' = Fully implemented in PS (FreeRTOS)
  vlnv?: string;
  instanceName: string;
  label: string;
  subtitle?: string;
  category: NodeCategory;
  headerTone: NodeHeaderTone;
  x: number;
  y: number;
  width?: number;
  config: {
    baseAddress?: string;
    dmaHeap?: string;
    bufferSize?: string;
    burstLength?: number;
    clockFreqMhz?: number;
    fftSize?: number;
    taps?: number;
    sampleRateMsps?: number;
    pinAssignment?: string;
    ioStandard?: string;
    interfaceMode?: string;
    ipMode?: 'static' | 'dhcp';
    staticIp?: string;
    netmask?: string;
    gateway?: string;
    tcpPort?: number;
    [key: string]: string | number | boolean | undefined;
  };
  pins: PinPort[];
}

export interface SchematicEdge {
  id: string;
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
  signalType: SignalType;
  label?: string;
}

export type HeaderGroup =
  | 'DATA1'
  | 'DATA2'
  | 'DATA3'
  | 'EMIO_ETH'
  | 'SD'
  | 'LED'
  | 'PL_XTAL';

export interface PinMapping {
  id?: number;
  projectId: number;
  nodeId: string;
  signalName: string;
  ebazPin: string;
  headerGroup: HeaderGroup;
  ioStandard: string;
  direction: 'in' | 'out' | 'inout';
}

export type ProjectStatus = 'draft' | 'bitstream_ready' | 'deployed';
export type ToolchainMode = 'mock' | 'real';

export interface ProjectRecord {
  id: number;
  name: string;
  description: string;
  targetBoard: string;
  osType: string;
  clockFreqMhz: number;
  sshHost: string;
  uartPort: string;
  jtagServer: string;
  toolchainMode: ToolchainMode;
  status: ProjectStatus;
  createdAt: string;
  updatedAt: string;
  blockCount?: number;
  netCount?: number;
  plCount?: number;
  psCount?: number;
  lastBuildAt?: string | null;
}

export type BuildStage =
  | 'vivado_tcl'
  | 'vivado_bitstream'
  | 'vitis_bsp'
  | 'vitis_elf'
  | 'flash_target';

export type BuildStatus = 'queued' | 'running' | 'success' | 'failed';

export interface BuildRunRecord {
  id: number;
  projectId: number;
  stage: BuildStage;
  status: BuildStatus;
  logsText: string;
  artifactPath: string | null;
  durationMs: number | null;
  createdAt: string;
}

export interface VerilogSourceFile {
  filename: string;
  moduleName: string;
  nodeType: string;
  content: string;
}

export interface DriverSourceFile {
  filename: string;
  headerFilename: string;
  instanceName: string;
  nodeId: string;
  nodeType: string;
  headerContent: string;
  sourceContent: string;
}

export interface BlockImplementationBundle {
  nodeId: string;
  instanceName: string;
  label: string;
  nodeType: string;
  domain: NodeDomain;
  hwKind: 'verilog_rtl' | 'xilinx_bd_ip' | 'ps_freertos';
  hwFilename: string;
  hwSummary: string;
  hwCode: string;
  driverHeaderFilename: string;
  driverSourceFilename: string;
  driverSummary: string;
  driverHeaderCode: string;
  driverSourceCode: string;
  axiBaseAddress?: string;
}

export interface CodegenBundle {
  cFilename: string;
  cCode: string;
  vivadoTcl: string;
  xdc: string;
  vitisTcl: string;
  flashJtagTcl: string;
  programPlJtagTcl: string;
  makefile: string;
  verilogFiles: VerilogSourceFile[];
  driverFiles: DriverSourceFile[];
  blockBundles: BlockImplementationBundle[];
}

export interface ToolchainBinaryInfo {
  name: string;
  available: boolean;
  path: string | null;
  version: string | null;
  source?: 'env' | 'path' | 'xilinx_root' | 'missing';
  warning?: string | null;
}

export interface ToolchainStatusResponse {
  platform: string;
  readyForVivado: boolean;
  readyForVitis: boolean;
  readyForBootgen: boolean;
  readyForJtag: boolean;
  artifactsDir?: string;
  warnings?: string[];
  tools: {
    vivado: ToolchainBinaryInfo;
    xsct: ToolchainBinaryInfo;
    vitis: ToolchainBinaryInfo;
    hwServer: ToolchainBinaryInfo;
    bootgen: ToolchainBinaryInfo;
    armGcc: ToolchainBinaryInfo;
    ssh: ToolchainBinaryInfo;
  };
}

export interface ToolchainVerifyCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface ToolchainVerifyResponse {
  ok: boolean;
  platform: string;
  verifiedAt: string;
  checks: ToolchainVerifyCheck[];
  status: ToolchainStatusResponse;
}

export interface JtagProbeScanResponse {
  ok: boolean;
  hwServerUrl: string;
  probes: string[];
  rawOutput: string;
  error?: string;
}

export type ProjectVersionSource =
  | 'manual'
  | 'auto_vivado'
  | 'auto_vitis'
  | 'auto_restore';

export interface ProjectVersionRecord {
  id: number;
  projectId: number;
  label: string;
  note: string;
  source: ProjectVersionSource;
  blockCount: number;
  netCount: number;
  pinCount: number;
  createdAt: string;
}

export interface ProjectVersionRestoreResponse {
  restoredVersion: ProjectVersionRecord;
  backupVersion: ProjectVersionRecord | null;
  project: ProjectRecord;
  nodes: SchematicNode[];
  edges: SchematicEdge[];
  pins: PinMapping[];
  codegen: CodegenBundle;
  cacheStatus?: BuildCacheStatus;
}

export type VivadoBuildPlan =
  | 'none'
  | 'cached'
  | 'impl_only'
  | 'synth_impl'
  | 'full';

export interface BuildCacheStatus {
  plan: VivadoBuildPlan;
  reason: string;
  changedParts: Array<'bd' | 'rtl' | 'xdc' | 'ps' | 'schema' | 'artifacts'>;
  hasBit: boolean;
  hasXsa: boolean;
  hasElf: boolean;
  sdkStale: boolean;
  sdkReason: string;
  lastHwBuildAt: string | null;
}

export interface ProjectDetailResponse {
  project: ProjectRecord;
  nodes: SchematicNode[];
  edges: SchematicEdge[];
  pins: PinMapping[];
  builds: BuildRunRecord[];
  codegen: CodegenBundle;
  cacheStatus?: BuildCacheStatus;
}
