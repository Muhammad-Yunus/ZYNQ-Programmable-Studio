import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'fs';
import path from 'path';
import * as schema from './schema';

const dataDir = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'zynqflow.db');
export const sqlite = new Database(dbPath);
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('foreign_keys = ON');

// Ensure tables exist immediately at boot
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    target_board TEXT NOT NULL DEFAULT 'EBAZ4205_XC7Z010',
    os_type TEXT NOT NULL DEFAULT 'FreeRTOS',
    clock_freq_mhz INTEGER NOT NULL DEFAULT 50,
    ssh_host TEXT NOT NULL DEFAULT '192.168.1.100',
    uart_port TEXT NOT NULL DEFAULT '/dev/ttyUSB0',
    jtag_server TEXT NOT NULL DEFAULT 'tcp:127.0.0.1:3121',
    toolchain_mode TEXT NOT NULL DEFAULT 'mock',
    status TEXT NOT NULL DEFAULT 'draft',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS project_graphs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    nodes_json TEXT NOT NULL DEFAULT '[]',
    edges_json TEXT NOT NULL DEFAULT '[]'
  );

  CREATE TABLE IF NOT EXISTS pin_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    signal_name TEXT NOT NULL,
    ebaz_pin TEXT NOT NULL,
    header_group TEXT NOT NULL,
    io_standard TEXT NOT NULL DEFAULT 'LVCMOS33',
    direction TEXT NOT NULL DEFAULT 'out'
  );

  CREATE TABLE IF NOT EXISTS build_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    stage TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    logs_text TEXT NOT NULL DEFAULT '',
    artifact_path TEXT,
    duration_ms INTEGER,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS project_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'manual',
    nodes_json TEXT NOT NULL DEFAULT '[]',
    edges_json TEXT NOT NULL DEFAULT '[]',
    pins_json TEXT NOT NULL DEFAULT '[]',
    block_count INTEGER NOT NULL DEFAULT 0,
    net_count INTEGER NOT NULL DEFAULT 0,
    pin_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_project_versions_project_id
    ON project_versions(project_id, id DESC);
`);

const projectCols = sqlite.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name: string }>;
if (!projectCols.some((c) => c.name === 'jtag_server')) {
  sqlite.exec(`ALTER TABLE projects ADD COLUMN jtag_server TEXT NOT NULL DEFAULT 'tcp:127.0.0.1:3121'`);
}

export const db = drizzle(sqlite, { schema });
