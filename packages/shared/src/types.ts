import { z } from 'zod';

// ---- Profiles & Enums ----

export const PerformanceProfileSchema = z.enum(['eco', 'standard', 'full']);
export type PerformanceProfile = z.infer<typeof PerformanceProfileSchema>;

export const SleepPolicySchema = z.enum(['always_on', 'allow_sleep']);
export type SleepPolicy = z.infer<typeof SleepPolicySchema>;

export const DeviceStatusSchema = z.enum(['online', 'offline', 'sleeping', 'degraded']);
export type DeviceStatus = z.infer<typeof DeviceStatusSchema>;

export const ServiceRunnerSchema = z.enum([
  'process',
  'docker',
  'compose',
  'systemd',
  'winservice',
]);
export type ServiceRunner = z.infer<typeof ServiceRunnerSchema>;

export const ServiceHealthStatusSchema = z.enum([
  'healthy',
  'unhealthy',
  'starting',
  'stopped',
  'unknown',
]);
export type ServiceHealthStatus = z.infer<typeof ServiceHealthStatusSchema>;

export const SecretAccessModeSchema = z.enum(['none', 'inject_only', 'read', 'write']);
export type SecretAccessMode = z.infer<typeof SecretAccessModeSchema>;

export const TokenActionSchema = z.enum([
  'read',
  'deploy',
  'exec',
  'restart',
  'task',
  'fs',
  'admin',
]);
export type TokenAction = z.infer<typeof TokenActionSchema>;

// ---- Device Telemetry & Capabilities ----

export const DiskUsageSchema = z.object({
  mount: z.string(),
  fsType: z.string().optional(),
  totalBytes: z.number().nonnegative(),
  usedBytes: z.number().nonnegative(),
  freeBytes: z.number().nonnegative(),
  usedPercent: z.number().min(0).max(100),
});
export type DiskUsage = z.infer<typeof DiskUsageSchema>;

export const GpuUsageSchema = z.object({
  index: z.number().int().nonnegative(),
  name: z.string(),
  memoryTotalMb: z.number().nonnegative(),
  memoryUsedMb: z.number().nonnegative(),
  memoryFreeMb: z.number().nonnegative(),
  utilizationPercent: z.number().min(0).max(100).optional(),
  temperatureC: z.number().optional(),
});
export type GpuUsage = z.infer<typeof GpuUsageSchema>;

export const HardwareInfoSchema = z.object({
  cpuModel: z.string().optional(),
  cpuCores: z.number().int().positive().optional(),
  osPretty: z.string().optional(),
  machineModel: z.string().optional(),
});
export type HardwareInfo = z.infer<typeof HardwareInfoSchema>;

export const MetricsSnapshotSchema = z.object({
  cpuPercent: z.number().min(0).max(100),
  memoryTotalBytes: z.number().nonnegative(),
  memoryUsedBytes: z.number().nonnegative(),
  memoryPercent: z.number().min(0).max(100),
  loadAvg1m: z.number().optional(),
  uptimeSeconds: z.number().nonnegative(),
  disks: z.array(DiskUsageSchema).default([]),
  gpus: z.array(GpuUsageSchema).default([]),
  hardware: HardwareInfoSchema.optional(),
  collectedAt: z.string(),
});
export type MetricsSnapshot = z.infer<typeof MetricsSnapshotSchema>;

export const RuntimeCapabilitySchema = z.object({
  name: z.string(),
  version: z.string().optional(),
  available: z.boolean(),
});
export type RuntimeCapability = z.infer<typeof RuntimeCapabilitySchema>;

export const AccessEndpointSchema = z.object({
  type: z.enum(['agent', 'ssh', 'tailscale', 'rdp', 'http', 'custom']),
  address: z.string(),
  port: z.number().int().positive().optional(),
  label: z.string().optional(),
});
export type AccessEndpoint = z.infer<typeof AccessEndpointSchema>;

export const PortEntrySchema = z.object({
  port: z.number().int().min(1).max(65535),
  protocol: z.enum(['tcp', 'udp']).default('tcp'),
  address: z.string().default('0.0.0.0'),
  pid: z.number().int().optional(),
  processName: z.string().optional(),
  serviceId: z.string().optional(),
});
export type PortEntry = z.infer<typeof PortEntrySchema>;

// ---- Device ----

export const RegisterDeviceRequestSchema = z.object({
  name: z.string().min(1).max(64),
  hostname: z.string().optional(),
  os: z.string().default('linux'),
  arch: z.string().default('x64'),
  profile: PerformanceProfileSchema.default('standard'),
  sleepPolicy: SleepPolicySchema.default('always_on'),
  offlineAlert: z.boolean().optional(),
  offlineGraceSeconds: z.number().int().min(10).max(86400).default(180),
  diskAlertPercent: z.number().min(50).max(99).default(85),
  directUrl: z.string().url().optional(),
  tags: z.array(z.string()).default([]),
  accessEndpoints: z.array(AccessEndpointSchema).default([]),
  notes: z.string().optional(),
});
export type RegisterDeviceRequest = z.infer<typeof RegisterDeviceRequestSchema>;

export const UpdateDeviceRequestSchema = RegisterDeviceRequestSchema.partial();
export type UpdateDeviceRequest = z.infer<typeof UpdateDeviceRequestSchema>;

export const DeviceHeartbeatRequestSchema = z.object({
  os: z.string().optional(),
  arch: z.string().optional(),
  hostname: z.string().optional(),
  agentVersion: z.string().optional(),
  bootId: z.string().max(128).optional(),
  directUrl: z.string().optional(),
  upgradeResult: z
    .object({
      status: z.enum(['failed', 'succeeded']),
      error: z.string().max(1000).optional(),
      targetVersion: z.string().max(64).optional(),
    })
    .optional(),
  metrics: MetricsSnapshotSchema.optional(),
  capabilities: z.array(RuntimeCapabilitySchema).optional(),
  ports: z.array(PortEntrySchema).optional(),
  accessEndpoints: z.array(AccessEndpointSchema).optional(),
  services: z
    .array(
      z.object({
        id: z.string().optional(),
        name: z.string(),
        runner: ServiceRunnerSchema,
        healthStatus: ServiceHealthStatusSchema,
        pid: z.number().int().optional(),
        ports: z.array(z.number().int()).default([]),
        restartCount: z.number().int().nonnegative().default(0),
        lastError: z.string().nullable().optional(),
      }),
    )
    .optional(),
});
export type DeviceHeartbeatRequest = z.infer<typeof DeviceHeartbeatRequestSchema>;

// ---- Agent Versioning & Upgrade ----

export const PendingUpgradeSchema = z.object({
  targetVersion: z.string().min(1).max(64),
  downloadUrl: z.string().url().optional(),
  requestedAt: z.string(),
  requestedBy: z.string().optional(),
  status: z.enum(['queued', 'in_progress', 'failed']),
  error: z.string().nullable().optional(),
});
export type PendingUpgrade = z.infer<typeof PendingUpgradeSchema>;

export const RequestDeviceUpgradeSchema = z.object({
  targetVersion: z.string().min(1).max(64).optional(),
  downloadUrl: z.string().url().optional(),
});
export type RequestDeviceUpgradeRequest = z.infer<typeof RequestDeviceUpgradeSchema>;

export const AgentSelfUpdateRequestSchema = z.object({
  targetVersion: z.string().min(1).max(64).default('latest'),
  downloadUrl: z.string().url().optional(),
  stagedBinaryPath: z.string().min(1).optional(),
});
export type AgentSelfUpdateRequest = z.infer<typeof AgentSelfUpdateRequestSchema>;

// ---- Services ----

export const HealthCheckConfigSchema = z.object({
  type: z.enum(['none', 'process', 'tcp', 'http', 'command']).default('process'),
  target: z.string().optional(),
  intervalSeconds: z.number().int().min(5).max(3600).default(30),
  timeoutSeconds: z.number().int().min(1).max(120).default(5),
  failureThreshold: z.number().int().min(1).max(20).default(3),
});
export type HealthCheckConfig = z.infer<typeof HealthCheckConfigSchema>;

export const CreateServiceRequestSchema = z.object({
  deviceId: z.string().min(1),
  name: z.string().min(1).max(64),
  runner: ServiceRunnerSchema.default('process'),
  command: z.string().optional(),
  cwd: z.string().optional(),
  unitName: z.string().optional(),
  composeFile: z.string().optional(),
  ports: z.array(z.number().int().min(1).max(65535)).default([]),
  ingressUrl: z.string().optional(),
  secretRefs: z.array(z.string()).default([]),
  env: z.record(z.string()).default({}),
  autoRecover: z.boolean().default(true),
  maxRestarts: z.number().int().min(0).max(50).default(5),
  alertOnDown: z.boolean().default(true),
  healthCheck: HealthCheckConfigSchema.default({}),
  notes: z.string().optional(),
});
export type CreateServiceRequest = z.infer<typeof CreateServiceRequestSchema>;

export const UpdateServiceRequestSchema = CreateServiceRequestSchema.omit({ deviceId: true }).partial();
export type UpdateServiceRequest = z.infer<typeof UpdateServiceRequestSchema>;

// ---- Secrets ----

export const UpsertSecretRequestSchema = z.object({
  key: z.string().min(1).max(128),
  value: z.string(),
  scope: z.string().min(1).max(128).default('global'),
  deviceId: z.string().nullable().optional(),
  description: z.string().max(500).optional(),
});
export type UpsertSecretRequest = z.infer<typeof UpsertSecretRequestSchema>;

// ---- Tokens & Scopes ----

export const TokenScopeSchema = z.object({
  isFullAdmin: z.boolean().default(false),
  devices: z.array(z.string()).default(['*']),
  actions: z.array(TokenActionSchema).default(['read']),
  secretMode: SecretAccessModeSchema.default('none'),
  secretScopes: z.array(z.string()).default([]),
});
export type TokenScope = z.infer<typeof TokenScopeSchema>;

export const CreateTokenRequestSchema = z.object({
  name: z.string().min(1).max(64),
  scope: TokenScopeSchema,
  expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
});
export type CreateTokenRequest = z.infer<typeof CreateTokenRequestSchema>;

// ---- Direct Ticket (Control Plane -> CLI -> Agent) ----

export const IssueTicketRequestSchema = z.object({
  deviceId: z.string().min(1),
  action: TokenActionSchema,
  secretRefs: z.array(z.string()).default([]),
  ttlSeconds: z.number().int().min(10).max(300).default(60),
});
export type IssueTicketRequest = z.infer<typeof IssueTicketRequestSchema>;

export const TicketPayloadSchema = z.object({
  jti: z.string(),
  deviceId: z.string(),
  tokenId: z.string(),
  action: TokenActionSchema,
  exp: z.number().int(),
  iat: z.number().int(),
});
export type TicketPayload = z.infer<typeof TicketPayloadSchema>;

// ---- Agent Direct Exec / Service Action / FS Push ----

export const AgentExecRequestSchema = z.object({
  command: z.string().min(1),
  cwd: z.string().optional(),
  timeoutSeconds: z.number().int().min(1).max(600).default(60),
  env: z.record(z.string()).default({}),
});
export type AgentExecRequest = z.infer<typeof AgentExecRequestSchema>;

export const AgentDeployServiceRequestSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1).max(64),
  runner: ServiceRunnerSchema.default('process'),
  command: z.string().optional(),
  cwd: z.string().optional(),
  unitName: z.string().optional(),
  composeFile: z.string().optional(),
  ports: z.array(z.number().int().min(1).max(65535)).default([]),
  env: z.record(z.string()).default({}),
  autoRecover: z.boolean().default(true),
  maxRestarts: z.number().int().min(0).max(50).default(5),
  alertOnDown: z.boolean().default(true),
  healthCheck: HealthCheckConfigSchema.default({}),
});
export type AgentDeployServiceRequest = z.infer<typeof AgentDeployServiceRequestSchema>;

export const DesiredServicesResponseSchema = z.object({
  services: z.array(AgentDeployServiceRequestSchema),
});
export type DesiredServicesResponse = z.infer<typeof DesiredServicesResponseSchema>;

export const AgentServiceActionRequestSchema = z.object({
  action: z.enum(['start', 'stop', 'restart']),
});
export type AgentServiceActionRequest = z.infer<typeof AgentServiceActionRequestSchema>;

export const AgentFsPushRequestSchema = z.object({
  remotePath: z.string().min(1),
  contentBase64: z.string(),
  mode: z.number().int().optional(),
});
export type AgentFsPushRequest = z.infer<typeof AgentFsPushRequestSchema>;

// ---- Device Events & Alerts ----

export const DeviceEventTypeSchema = z.enum([
  'service.down',
  'service.recovered',
  'service.recover_exhausted',
  'disk.high',
  'device.offline',
  'alert.test',
]);
export type DeviceEventType = z.infer<typeof DeviceEventTypeSchema>;

export const ReportDeviceEventRequestSchema = z.object({
  type: DeviceEventTypeSchema,
  serviceId: z.string().nullable().optional(),
  serviceName: z.string().nullable().optional(),
  message: z.string().min(1).max(1000),
});
export type ReportDeviceEventRequest = z.infer<typeof ReportDeviceEventRequestSchema>;

// ---- Automation Tasks & Cron ----

export const CreateTaskRequestSchema = z.object({
  deviceId: z.string().min(1),
  name: z.string().min(1).max(64),
  command: z.string().min(1),
  cwd: z.string().optional(),
  scheduleCron: z.string().max(64).nullable().optional(),
  secretRefs: z.array(z.string()).default([]),
  timeoutSeconds: z.number().int().min(1).max(3600).default(120),
  enabled: z.boolean().default(true),
  alertOnFailure: z.boolean().default(true),
  notes: z.string().max(500).optional(),
});
export type CreateTaskRequest = z.infer<typeof CreateTaskRequestSchema>;

export const UpdateTaskRequestSchema = CreateTaskRequestSchema.omit({ deviceId: true }).partial();
export type UpdateTaskRequest = z.infer<typeof UpdateTaskRequestSchema>;

export const ReportTaskRunRequestSchema = z.object({
  taskId: z.string().min(1),
  trigger: z.enum(['manual', 'cron']).default('manual'),
  status: z.enum(['success', 'failed']),
  exitCode: z.number().int().nullable().optional(),
  stdout: z.string().default(''),
  stderr: z.string().default(''),
  durationMs: z.number().int().nonnegative().default(0),
});
export type ReportTaskRunRequest = z.infer<typeof ReportTaskRunRequestSchema>;
