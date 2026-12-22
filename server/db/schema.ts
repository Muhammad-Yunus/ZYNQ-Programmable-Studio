import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const projects = sqliteTable('projects', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  targetBoard: text('target_board').notNull().default('EBAZ4205_XC7Z010'),
  osType: text('os_type').notNull().default('FreeRTOS'),
  clockFreqMhz: integer('clock_freq_mhz').notNull().default(50),
  sshHost: text('ssh_host').notNull().default('192.168.1.100'),
  uartPort: text('uart_port').notNull().default('/dev/ttyUSB0'),
  jtagServer: text('jtag_server').notNull().default('tcp:127.0.0.1:3121'),
  toolchainMode: text('toolchain_mode').notNull().default('mock'),
  status: text('status').notNull().default('draft'), // 'draft' | 'bitstream_ready' | 'deployed'
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const projectGraphs = sqliteTable('project_graphs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  projectId: integer('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  nodesJson: text('nodes_json').notNull().default('[]'),
  edgesJson: text('edges_json').notNull().default('[]'),
});

export const pinMappings = sqliteTable('pin_mappings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  projectId: integer('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  nodeId: text('node_id').notNull(),
  signalName: text('signal_name').notNull(),
  ebazPin: text('ebaz_pin').notNull(),
  headerGroup: text('header_group').notNull(), // DATA1 | DATA2 | DATA3 | EMIO_ETH | SD | LED | PL_XTAL
  ioStandard: text('io_standard').notNull().default('LVCMOS33'),
  direction: text('direction').notNull().default('out'), // in | out | inout
});

export const buildRuns = sqliteTable('build_runs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  projectId: integer('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  stage: text('stage').notNull(), // vivado_tcl | vivado_bitstream | vitis_bsp | vitis_elf | flash_target
  status: text('status').notNull().default('queued'), // queued | running | success | failed
  logsText: text('logs_text').notNull().default(''),
  artifactPath: text('artifact_path'),
  durationMs: integer('duration_ms'),
  createdAt: text('created_at').notNull(),
});

export const projectVersions = sqliteTable('project_versions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  projectId: integer('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  note: text('note').notNull().default(''),
  source: text('source').notNull().default('manual'), // manual | auto_vivado | auto_vitis | auto_restore
  nodesJson: text('nodes_json').notNull().default('[]'),
  edgesJson: text('edges_json').notNull().default('[]'),
  pinsJson: text('pins_json').notNull().default('[]'),
  blockCount: integer('block_count').notNull().default(0),
  netCount: integer('net_count').notNull().default(0),
  pinCount: integer('pin_count').notNull().default(0),
  createdAt: text('created_at').notNull(),
});

