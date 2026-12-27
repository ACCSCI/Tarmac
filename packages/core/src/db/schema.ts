import type { SqlDriver } from './driver.ts';

const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    hostname TEXT,
    os TEXT,
    arch TEXT,
    profile TEXT NOT NULL DEFAULT 'standard',
    sleep_policy TEXT NOT NULL DEFAULT 'always_on',
    offline_alert INTEGER NOT NULL DEFAULT 0,
    offline_grace_seconds INTEGER NOT NULL DEFAULT 180,
    disk_alert_percent INTEGER NOT NULL DEFAULT 85,
    direct_url TEXT,
    agent_token_hash TEXT,
    signing_secret_enc TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    access_endpoints_json TEXT NOT NULL DEFAULT '[]',
    capabilities_json TEXT NOT NULL DEFAULT '[]',
    metrics_json TEXT,
    ports_json TEXT NOT NULL DEFAULT '[]',
    agent_version TEXT,
    agent_boot_id TEXT,
    pending_upgrade_json TEXT,
    notes TEXT,
    last_seen_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS services (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    name TEXT NOT NULL,
    runner TEXT NOT NULL DEFAULT 'process',
    command TEXT,
    cwd TEXT,
    unit_name TEXT,
    compose_file TEXT,
    ports_json TEXT NOT NULL DEFAULT '[]',
    ingress_url TEXT,
    secret_refs_json TEXT NOT NULL DEFAULT '[]',
    env_json TEXT NOT NULL DEFAULT '{}',
    auto_recover INTEGER NOT NULL DEFAULT 1,
    max_restarts INTEGER NOT NULL DEFAULT 5,
    alert_on_down INTEGER NOT NULL DEFAULT 1,
    health_check_json TEXT NOT NULL DEFAULT '{}',
    health_status TEXT NOT NULL DEFAULT 'unknown',
    pid INTEGER,
    restart_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS secrets (
    id TEXT PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    scope TEXT NOT NULL DEFAULT 'global',
    device_id TEXT,
    ciphertext TEXT NOT NULL,
    description TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tokens (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    scope_json TEXT NOT NULL,
    expires_at TEXT,
    revoked_at TEXT,
    last_used_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    token_id TEXT,
    token_name TEXT,
    action TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id TEXT,
    device_id TEXT,
    status TEXT NOT NULL,
    detail_json TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS alert_events (
    id TEXT PRIMARY KEY,
    device_id TEXT,
    service_id TEXT,
    type TEXT NOT NULL,
    message TEXT,
    notified INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    name TEXT NOT NULL,
    command TEXT NOT NULL,
    cwd TEXT,
    schedule_cron TEXT,
    secret_refs_json TEXT NOT NULL DEFAULT '[]',
    timeout_seconds INTEGER NOT NULL DEFAULT 120,
    enabled INTEGER NOT NULL DEFAULT 1,
    alert_on_failure INTEGER NOT NULL DEFAULT 1,
    notes TEXT,
    last_run_at TEXT,
    last_status TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (device_id, name)
  )`,
  `CREATE TABLE IF NOT EXISTS task_runs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    trigger TEXT NOT NULL DEFAULT 'manual',
    status TEXT NOT NULL,
    exit_code INTEGER,
    stdout TEXT NOT NULL DEFAULT '',
    stderr TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    emailVerified INTEGER NOT NULL DEFAULT 0,
    image TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS session (
    id TEXT PRIMARY KEY,
    expiresAt TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    ipAddress TEXT,
    userAgent TEXT,
    userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS account (
    id TEXT PRIMARY KEY,
    accountId TEXT NOT NULL,
    providerId TEXT NOT NULL,
    userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    accessToken TEXT,
    refreshToken TEXT,
    idToken TEXT,
    accessTokenExpiresAt TEXT,
    refreshTokenExpiresAt TEXT,
    scope TEXT,
    password TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS verification (
    id TEXT PRIMARY KEY,
    identifier TEXT NOT NULL,
    value TEXT NOT NULL,
    expiresAt TEXT NOT NULL,
    createdAt TEXT,
    updatedAt TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS tarmac_users (
    email TEXT PRIMARY KEY,
    role TEXT NOT NULL DEFAULT 'admin',
    enabled INTEGER NOT NULL DEFAULT 1,
    invited_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS device_auth_requests (
    device_code TEXT PRIMARY KEY,
    user_code TEXT NOT NULL UNIQUE,
    client_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    approved_by TEXT,
    issued_token_enc TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_services_device ON services (device_id)',
  'CREATE INDEX IF NOT EXISTS idx_secrets_scope ON secrets (scope)',
  'CREATE INDEX IF NOT EXISTS idx_secrets_device ON secrets (device_id)',
  'CREATE INDEX IF NOT EXISTS idx_audit_device ON audit_logs (device_id)',
  'CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs (created_at)',
  'CREATE INDEX IF NOT EXISTS idx_alert_events_device ON alert_events (device_id, type)',
  'CREATE INDEX IF NOT EXISTS idx_tasks_device ON tasks (device_id)',
  'CREATE INDEX IF NOT EXISTS idx_task_runs_task_created ON task_runs (task_id, created_at DESC)',
];

export async function createTables(db: SqlDriver): Promise<void> {
  for (const statement of SCHEMA_STATEMENTS) {
    await db.exec(statement);
  }

  const deviceCols = await db.query<{ name: string }>('PRAGMA table_info(devices)');
  const colNames = new Set(deviceCols.map((col) => col.name));
  if (!colNames.has('agent_version')) {
    await db.exec('ALTER TABLE devices ADD COLUMN agent_version TEXT');
  }
  if (!colNames.has('pending_upgrade_json')) {
    await db.exec('ALTER TABLE devices ADD COLUMN pending_upgrade_json TEXT');
  }
  if (!colNames.has('agent_boot_id')) {
    await db.exec('ALTER TABLE devices ADD COLUMN agent_boot_id TEXT');
  }
}
