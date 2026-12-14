export interface FlagSpec {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'csv';
  required?: boolean;
  default?: string | number | boolean;
  enum?: string[];
  description: string;
}

export interface SubcommandSpec {
  name: string;
  usage: string;
  summary: string;
  flags?: FlagSpec[];
  examples?: string[];
}

export interface CommandGroupSpec {
  name: string;
  summary: string;
  usage: string;
  subcommands: SubcommandSpec[];
}

const DEVICE_TARGET_FLAG: FlagSpec = {
  name: '--device',
  type: 'string',
  required: true,
  description: 'Target device ID or name',
};

const DRY_RUN_FLAG: FlagSpec = {
  name: '--dry-run',
  type: 'boolean',
  description: 'Validate inputs and preview the API payload without executing',
};

const WORKSPACE_FLAGS: FlagSpec[] = [
  { name: '--profile', type: 'string', description: 'Select workspace profile (local, cloud, etc.)' },
  { name: '--workspace', type: 'string', description: 'Alias for --profile when command uses device --profile' },
  { name: '--json', type: 'boolean', description: 'Emit structured JSON (also enabled via TARMAC_OUTPUT=json)' },
];

export const COMMAND_GROUPS: CommandGroupSpec[] = [
  {
    name: 'auth',
    summary: 'Manage workspace profiles (local/cloud) and Browser Device Flow login',
    usage: 'tarmac auth <login|profiles|use|whoami>',
    subcommands: [
      {
        name: 'login',
        usage: 'tarmac auth login [--url <url>] [--token <tok>] [--profile <name>] [--no-default] [--no-open]',
        summary: 'Authorize CLI via browser Device Flow, explicit token, or local auto-detect',
        flags: [
          { name: '--url', type: 'string', description: 'Control plane URL' },
          { name: '--token', type: 'string', description: 'API/Admin token (skip browser flow)' },
          { name: '--profile', type: 'string', description: 'Profile name (auto-detected if omitted)' },
          { name: '--no-default', type: 'boolean', description: 'Save profile without setting it as default' },
          { name: '--name', type: 'string', default: 'tarmac-cli', description: 'Client name shown in approval page' },
          { name: '--no-open', type: 'boolean', description: 'Print authorization URL without opening a browser' },
        ],
        examples: ['tarmac auth login --profile cloud --url https://ops.example.com --json'],
      },
      {
        name: 'profiles',
        usage: 'tarmac auth profiles [--json]',
        summary: 'List saved and auto-detected workspace profiles',
      },
      {
        name: 'use',
        usage: 'tarmac auth use <profile>',
        summary: 'Switch default workspace profile',
      },
      {
        name: 'whoami',
        usage: 'tarmac auth whoami [--json]',
        summary: 'Inspect current token identity, role, and permission scope',
      },
    ],
  },
  {
    name: 'overview',
    summary: 'Get fleet counts and recent audit activity',
    usage: 'tarmac overview [--json]',
    subcommands: [
      {
        name: 'overview',
        usage: 'tarmac overview [--json]',
        summary: 'Fetch control-plane overview counts and recent audit log',
      },
    ],
  },
  {
    name: 'devices',
    summary: 'List, inspect, register, update, upgrade, and delete managed hosts',
    usage: 'tarmac devices <list|inspect|register|update|upgrade|delete>',
    subcommands: [
      {
        name: 'list',
        usage: 'tarmac devices list [--full] [--json]',
        summary: 'List devices (compact summary by default; pass --full for complete telemetry)',
        flags: [
          { name: '--full', type: 'boolean', description: 'Return full uncondensed metrics, disks, and ports' },
        ],
      },
      {
        name: 'inspect',
        usage: 'tarmac devices inspect <idOrName> [--include <sections>] [--full] [--json]',
        summary: 'Inspect one device by ID or name with optional section filtering',
        flags: [
          {
            name: '--include',
            type: 'csv',
            description: 'Return only core metadata + requested sections (hardware,metrics,disks,gpus,ports,capabilities,endpoints,notes)',
          },
          { name: '--full', type: 'boolean', description: 'Return all ports without 25-port summary truncation' },
        ],
        examples: ['tarmac devices inspect gpu-workstation --include gpus,disks --json'],
      },
      {
        name: 'register',
        usage: 'tarmac devices register --name <name> [--os linux|win32|darwin] [--profile eco|standard|full] [--direct-url <url>] [--dry-run]',
        summary: 'Register a new device and generate agent credentials',
        flags: [
          { name: '--name', type: 'string', required: true, description: 'Unique device name' },
          { name: '--os', type: 'string', default: 'linux', description: 'Operating system' },
          { name: '--profile', type: 'string', default: 'standard', enum: ['eco', 'standard', 'full'], description: 'Telemetry profile tier' },
          { name: '--sleep-policy', type: 'string', default: 'always_on', enum: ['always_on', 'allow_sleep'], description: 'Sleep awareness policy' },
          { name: '--direct-url', type: 'string', description: 'Agent direct URL (http://host:8788)' },
          DRY_RUN_FLAG,
        ],
      },
      {
        name: 'update',
        usage: 'tarmac devices update <idOrName> [--profile <tier>] [--offline-alert <bool>] [--direct-url <url>] [--dry-run]',
        summary: 'Update device configuration',
        flags: [
          { name: '--profile', type: 'string', enum: ['eco', 'standard', 'full'], description: 'Telemetry profile tier' },
          { name: '--offline-alert', type: 'boolean', description: 'Enable/disable offline alerts' },
          { name: '--direct-url', type: 'string', description: 'Agent direct URL' },
          { name: '--workspace', type: 'string', description: 'Target workspace profile (use instead of --profile)' },
          DRY_RUN_FLAG,
        ],
      },
      {
        name: 'upgrade',
        usage: 'tarmac devices upgrade <idOrName> [--version <ver>] [--url <url>] [--binary <path>] [--queue] [--dry-run] [--json]',
        summary: 'Upgrade tarmac-agent on a managed host via direct self-update, legacy fallback, binary push, or heartbeat queue',
        flags: [
          { name: '--version', type: 'string', description: 'Target release version (default: current control-plane version, or "latest")' },
          { name: '--url', type: 'string', description: 'Custom release archive download URL (.tar.gz or .zip)' },
          { name: '--binary', type: 'string', description: 'Local tarmac-agent binary file to push directly via /fs/push and activate' },
          { name: '--queue', type: 'boolean', description: 'Queue upgrade in Core for next agent heartbeat (>=0.2.2 agents)' },
          DRY_RUN_FLAG,
        ],
        examples: [
          'tarmac devices upgrade gpu-box --json',
          'tarmac devices upgrade gpu-box --queue --json',
          'tarmac devices upgrade gpu-box --binary ./dist/tarmac-agent --json',
        ],
      },
      {
        name: 'delete',
        usage: 'tarmac devices delete <idOrName> [--dry-run] [--json]',
        summary: 'Delete a registered device from the control plane',
        flags: [DRY_RUN_FLAG],
      },
    ],
  },
  {
    name: 'ports',
    summary: 'Inspect listening TCP/UDP ports on a device',
    usage: 'tarmac ports list --device <idOrName> [--json]',
    subcommands: [
      {
        name: 'list',
        usage: 'tarmac ports list --device <idOrName> [--json]',
        summary: 'List all listening ports and owning processes reported by a device',
        flags: [DEVICE_TARGET_FLAG],
      },
    ],
  },
  {
    name: 'services',
    summary: 'Manage and deploy supervised services with self-healing and secret injection',
    usage: 'tarmac services <list|create|deploy|update|delete|start|stop|restart|logs>',
    subcommands: [
      {
        name: 'list',
        usage: 'tarmac services list [--device <idOrName>] [--json]',
        summary: 'List managed services across the fleet or for a single device',
        flags: [{ name: '--device', type: 'string', description: 'Filter by device ID or name' }],
      },
      {
        name: 'create',
        usage: 'tarmac services create --device <idOrName> --name <name> [options] [--dry-run]',
        summary: 'Register a service record in Core without dispatching directly to Agent',
        flags: [
          DEVICE_TARGET_FLAG,
          { name: '--name', type: 'string', required: true, description: 'Service name' },
          { name: '--runner', type: 'string', default: 'process', enum: ['process', 'docker', 'compose', 'systemd', 'winservice'], description: 'Runner type' },
          { name: '--cmd', type: 'string', description: 'Process command' },
          { name: '--cwd', type: 'string', description: 'Working directory' },
          { name: '--secret-ref', type: 'csv', description: 'Vault secret keys/scopes to inject' },
          { name: '--auto-recover', type: 'boolean', description: 'Enable automatic crash restarts' },
          { name: '--alert-on-down', type: 'boolean', description: 'Alert when unhealthy' },
          DRY_RUN_FLAG,
        ],
      },
      {
        name: 'deploy',
        usage: 'tarmac services deploy --device <idOrName> --name <name> [--runner ...] [--cmd <cmd>] [--port auto|<num>] [--secret-ref <refs>] [--dry-run]',
        summary: 'Register/update service in Core and deploy directly to the device Agent',
        flags: [
          DEVICE_TARGET_FLAG,
          { name: '--name', type: 'string', required: true, description: 'Service name' },
          { name: '--runner', type: 'string', default: 'process', enum: ['process', 'docker', 'compose', 'systemd', 'winservice'], description: 'Runner type' },
          { name: '--cmd', type: 'string', description: 'Command for process/docker runner' },
          { name: '--cwd', type: 'string', description: 'Working directory' },
          { name: '--port', type: 'string', description: 'Port number or "auto" to pick a free port' },
          { name: '--unit-name', type: 'string', description: 'systemd or Windows service unit name' },
          { name: '--compose-file', type: 'string', description: 'Docker compose YAML file path' },
          { name: '--secret-ref', type: 'csv', description: 'Comma-separated Vault keys/scopes to inject' },
          { name: '--auto-recover', type: 'boolean', default: true, description: 'Auto-restart on crash' },
          { name: '--alert-on-down', type: 'boolean', default: true, description: 'Send alert on down event' },
          { name: '--max-restarts', type: 'number', default: 5, description: 'Max restart attempts (0-50)' },
          { name: '--health-http', type: 'string', description: 'HTTP health check URL' },
          { name: '--health-tcp', type: 'string', description: 'TCP host:port health check target' },
          { name: '--health-interval', type: 'number', default: 30, description: 'Health check interval seconds' },
          { name: '--health-timeout', type: 'number', default: 5, description: 'Health check timeout seconds' },
          { name: '--health-failures', type: 'number', default: 3, description: 'Consecutive failures before unhealthy' },
          DRY_RUN_FLAG,
        ],
        examples: [
          'tarmac services deploy --device gpu-box --name api --runner process --cmd "python3 app.py" --port auto --secret-ref prod/db --json',
        ],
      },
      {
        name: 'update',
        usage: 'tarmac services update <serviceId> [options] [--dry-run] [--json]',
        summary: 'Update service configuration in Core',
        flags: [
          { name: '--name', type: 'string', description: 'New service name' },
          { name: '--runner', type: 'string', enum: ['process', 'docker', 'compose', 'systemd', 'winservice'], description: 'Runner type' },
          { name: '--cmd', type: 'string', description: 'Process command' },
          { name: '--cwd', type: 'string', description: 'Working directory' },
          { name: '--secret-ref', type: 'csv', description: 'Vault secret keys/scopes' },
          { name: '--auto-recover', type: 'boolean', description: 'Toggle auto-recovery' },
          { name: '--alert-on-down', type: 'boolean', description: 'Toggle down alert' },
          { name: '--max-restarts', type: 'number', description: 'Max restarts (0-50)' },
          DRY_RUN_FLAG,
        ],
      },
      {
        name: 'upgrade',
        usage: 'tarmac devices upgrade <idOrName> [--version <ver>] [--url <url>] [--binary <path>] [--queue] [--dry-run] [--json]',
        summary: 'Upgrade tarmac-agent on a managed host via direct self-update, legacy fallback, binary push, or heartbeat queue',
        flags: [
          { name: '--version', type: 'string', description: 'Target release version (default: current control-plane version, or "latest")' },
          { name: '--url', type: 'string', description: 'Custom release archive download URL (.tar.gz or .zip)' },
          { name: '--binary', type: 'string', description: 'Local tarmac-agent binary file to push directly via /fs/push and activate' },
          { name: '--queue', type: 'boolean', description: 'Queue upgrade in Core for next agent heartbeat (>=0.2.2 agents)' },
          DRY_RUN_FLAG,
        ],
        examples: [
          'tarmac devices upgrade gpu-box --json',
          'tarmac devices upgrade gpu-box --queue --json',
          'tarmac devices upgrade gpu-box --binary ./dist/tarmac-agent --json',
        ],
      },
      {
        name: 'delete',
        usage: 'tarmac services delete <serviceId> [--dry-run] [--json]',
        summary: 'Delete a managed service from Core',
        flags: [DRY_RUN_FLAG],
      },
      {
        name: 'start',
        usage: 'tarmac services start <deviceIdOrName>/<serviceName> [--json]',
        summary: 'Start a managed service directly via Agent ticket',
      },
      {
        name: 'stop',
        usage: 'tarmac services stop <deviceIdOrName>/<serviceName> [--json]',
        summary: 'Stop a managed service directly via Agent ticket',
      },
      {
        name: 'restart',
        usage: 'tarmac services restart <deviceIdOrName>/<serviceName> [--json]',
        summary: 'Restart a managed service directly via Agent ticket',
      },
      {
        name: 'logs',
        usage: 'tarmac services logs <deviceIdOrName>/<serviceName> [--tail 200] [--max-bytes 16384] [--full] [--json]',
        summary: 'Fetch service logs (bounded to 16KB in --json mode unless --full is set)',
        flags: [
          { name: '--tail', type: 'number', default: 200, description: 'Number of log lines to request' },
          { name: '--max-bytes', type: 'number', default: 16384, description: 'Max UTF-8 bytes returned before tail truncation' },
          { name: '--full', type: 'boolean', description: 'Disable --max-bytes truncation' },
        ],
      },
    ],
  },
  {
    name: 'secrets',
    summary: 'Manage AES-256-GCM encrypted Vault entries without plaintext .env files',
    usage: 'tarmac secrets <list|set|get|delete>',
    subcommands: [
      {
        name: 'list',
        usage: 'tarmac secrets list [--scope <scope>] [--json]',
        summary: 'List secret metadata (never returns secret values)',
        flags: [{ name: '--scope', type: 'string', description: 'Optional scope filter' }],
      },
      {
        name: 'set',
        usage: 'tarmac secrets set <key> [value] [--value-stdin | --from-env <ENV>] [--scope <scope>] [--device <idOrName>] [--description <text>] [--dry-run]',
        summary: 'Store or update an encrypted secret (prefer --value-stdin or --from-env to avoid shell history)',
        flags: [
          { name: '--value-stdin', type: 'boolean', description: 'Read secret value cleanly from stdin' },
          { name: '--from-env', type: 'string', description: 'Read secret value from process environment variable' },
          { name: '--scope', type: 'string', default: 'global', description: 'Access scope tag' },
          { name: '--device', type: 'string', description: 'Restrict secret to a specific device ID or name' },
          { name: '--description', type: 'string', description: 'Optional description' },
          DRY_RUN_FLAG,
        ],
      },
      {
        name: 'get',
        usage: 'tarmac secrets get <key> [--json]',
        summary: 'Decrypt and return a secret value (requires read secret permission)',
      },
      {
        name: 'upgrade',
        usage: 'tarmac devices upgrade <idOrName> [--version <ver>] [--url <url>] [--binary <path>] [--queue] [--dry-run] [--json]',
        summary: 'Upgrade tarmac-agent on a managed host via direct self-update, legacy fallback, binary push, or heartbeat queue',
        flags: [
          { name: '--version', type: 'string', description: 'Target release version (default: current control-plane version, or "latest")' },
          { name: '--url', type: 'string', description: 'Custom release archive download URL (.tar.gz or .zip)' },
          { name: '--binary', type: 'string', description: 'Local tarmac-agent binary file to push directly via /fs/push and activate' },
          { name: '--queue', type: 'boolean', description: 'Queue upgrade in Core for next agent heartbeat (>=0.2.2 agents)' },
          DRY_RUN_FLAG,
        ],
        examples: [
          'tarmac devices upgrade gpu-box --json',
          'tarmac devices upgrade gpu-box --queue --json',
          'tarmac devices upgrade gpu-box --binary ./dist/tarmac-agent --json',
        ],
      },
      {
        name: 'delete',
        usage: 'tarmac secrets delete <key> [--dry-run] [--json]',
        summary: 'Delete a secret from Vault',
        flags: [DRY_RUN_FLAG],
      },
    ],
  },
  {
    name: 'tokens',
    summary: 'Issue, list, and revoke scoped or admin API/Agent tokens',
    usage: 'tarmac tokens <list|create|revoke>',
    subcommands: [
      { name: 'list', usage: 'tarmac tokens list [--json]', summary: 'List issued tokens' },
      {
        name: 'create',
        usage: 'tarmac tokens create --name <name> [--admin] [--devices <csv>] [--actions <csv>] [--secret-mode <mode>] [--secret-scopes <csv>] [--expires-in-days <n>]',
        summary: 'Issue a scoped or full-admin token',
      },
      { name: 'revoke', usage: 'tarmac tokens revoke <id> [--json]', summary: 'Revoke a token' },
    ],
  },
  {
    name: 'tasks',
    summary: 'Manage and trigger local/scheduled automation tasks across devices',
    usage: 'tarmac tasks <list|create|update|delete|runs|run>',
    subcommands: [
      { name: 'list', usage: 'tarmac tasks list [--device <idOrName>] [--json]', summary: 'List automation tasks' },
      {
        name: 'create',
        usage: 'tarmac tasks create --device <idOrName> --name <name> --cmd <cmd> [--cron <expr>] [--cwd <dir>] [--secret-ref <refs>] [--dry-run]',
        summary: 'Create a manual or Cron task',
        flags: [
          DEVICE_TARGET_FLAG,
          { name: '--name', type: 'string', required: true, description: 'Task name' },
          { name: '--cmd', type: 'string', required: true, description: 'Command to execute' },
          { name: '--cron', type: 'string', description: '5-field cron schedule' },
          { name: '--cwd', type: 'string', description: 'Working directory' },
          { name: '--secret-ref', type: 'csv', description: 'Vault secrets to inject' },
          { name: '--timeout', type: 'number', default: 120, description: 'Timeout seconds' },
          DRY_RUN_FLAG,
        ],
      },
      {
        name: 'update',
        usage: 'tarmac tasks update <id> [--enabled <bool>] [--cron <expr>] [--cmd <cmd>] [--alert-on-failure <bool>] [--dry-run]',
        summary: 'Update an existing automation task',
        flags: [DRY_RUN_FLAG],
      },
      { name: 'delete', usage: 'tarmac tasks delete <id> [--dry-run] [--json]', summary: 'Delete a task', flags: [DRY_RUN_FLAG] },
      { name: 'runs', usage: 'tarmac tasks runs <id> [--limit 20] [--json]', summary: 'Inspect task execution history' },
      { name: 'run', usage: 'tarmac tasks run <id> [--json]', summary: 'Execute a task immediately via Agent ticket' },
    ],
  },
  {
    name: 'audit',
    summary: 'Inspect control-plane audit trail',
    usage: 'tarmac audit list [--limit 50] [--json]',
    subcommands: [
      { name: 'list', usage: 'tarmac audit list [--limit 50] [--json]', summary: 'List recent audit events' },
    ],
  },
  {
    name: 'alerts',
    summary: 'Inspect alerts, configure notification email/Webhook online, and test delivery',
    usage: 'tarmac alerts <list|test|settings>',
    subcommands: [
      { name: 'list', usage: 'tarmac alerts list [--limit 30] [--json]', summary: 'List recent alert events' },
      { name: 'test', usage: 'tarmac alerts test [--json]', summary: 'Trigger and record a test alert' },
      {
        name: 'settings',
        usage: 'tarmac alerts settings [get|set] [--email <csv> | --clear-email] [--webhook <url> | --clear-webhook] [--dry-run] [--json]',
        summary: 'Read or update alert recipient email(s) and Webhook URL online',
        flags: [
          { name: '--email', type: 'string', description: 'Alert recipient email(s), comma-separated' },
          { name: '--webhook', type: 'string', description: 'Webhook URL (http:// or https://)' },
          { name: '--clear-email', type: 'boolean', description: 'Clear DB email override (revert to env default)' },
          { name: '--clear-webhook', type: 'boolean', description: 'Clear DB webhook override' },
          DRY_RUN_FLAG,
        ],
      },
    ],
  },
  {
    name: 'fs',
    summary: 'Push local files directly to a device via short-lived ticket',
    usage: 'tarmac fs push <localPath> <deviceIdOrName>:<remotePath> [--json]',
    subcommands: [
      {
        name: 'push',
        usage: 'tarmac fs push <localPath> <deviceIdOrName>:<remotePath> [--json]',
        summary: 'Upload a local file directly to the device Agent',
      },
    ],
  },
  {
    name: 'ssh',
    summary: 'Open interactive SSH or run non-interactive remote SSH command using Vault keys',
    usage: 'tarmac ssh <deviceIdOrName> [--user <user>] [--port <port>] [--key-secret <key>] [--max-bytes 16384] [--full] [--interactive] [-- <command>]',
    subcommands: [
      {
        name: 'ssh',
        usage: 'tarmac ssh <deviceIdOrName> [--user <user>] [--port <port>] [--key-secret <key>] [-- <command>]',
        summary: 'Connect via SSH (defaults to BatchMode=yes when executing a command or non-TTY)',
        flags: [
          { name: '--user', type: 'string', description: 'Override SSH username' },
          { name: '--port', type: 'number', description: 'Override SSH port' },
          { name: '--key-secret', type: 'string', description: 'Vault key containing private key' },
          { name: '--interactive', type: 'boolean', description: 'Disable BatchMode=yes for interactive PTY sessions' },
          { name: '--max-bytes', type: 'number', default: 16384, description: 'Max stdout/stderr bytes in --json mode' },
          { name: '--full', type: 'boolean', description: 'Disable --max-bytes truncation' },
        ],
      },
    ],
  },
  {
    name: 'exec',
    summary: 'Execute a one-off command directly on a device with Vault secret injection',
    usage: 'tarmac exec --device <idOrName> [--secret-ref a,b] [--cwd <dir>] [--timeout 60] [--max-bytes 16384] [--full] -- <command>',
    subcommands: [
      {
        name: 'exec',
        usage: 'tarmac exec --device <idOrName> [--secret-ref a,b] [--cwd <dir>] [--timeout 60] -- <command>',
        summary: 'Run a shell command on a device via direct HMAC ticket',
        flags: [
          DEVICE_TARGET_FLAG,
          { name: '--secret-ref', type: 'csv', description: 'Vault keys/scopes injected as env vars' },
          { name: '--cwd', type: 'string', description: 'Working directory' },
          { name: '--timeout', type: 'number', default: 60, description: 'Timeout in seconds (1-600)' },
          { name: '--max-bytes', type: 'number', default: 16384, description: 'Max stdout/stderr bytes in --json mode' },
          { name: '--full', type: 'boolean', description: 'Disable --max-bytes truncation' },
        ],
      },
    ],
  },
  {
    name: 'mcp',
    summary: 'Run stdio MCP server exposing fleet, service, Vault, and alert tools',
    usage: 'tarmac mcp serve [--profile <name>]',
    subcommands: [
      { name: 'serve', usage: 'tarmac mcp serve [--profile <name>]', summary: 'Start JSON-RPC stdio MCP server' },
    ],
  },
  {
    name: 'guide',
    summary: 'Print beginner onboarding guide',
    usage: 'tarmac guide [--lang zh|en] [--json]',
    subcommands: [
      { name: 'guide', usage: 'tarmac guide [--lang zh|en] [--json]', summary: 'Render quick-start guide' },
    ],
  },
  {
    name: 'prompt',
    summary: 'Print scenario-specific AI setup prompts',
    usage: 'tarmac prompt [list|gpu|cf|vps|local|add-device|project] [--lang zh|en]',
    subcommands: [
      { name: 'prompt', usage: 'tarmac prompt [list|gpu|cf|vps|local|add-device|project] [--lang zh|en]', summary: 'List or print AI prompt templates' },
    ],
  },
  {
    name: 'schema',
    summary: 'Emit machine-readable command & flag schemas (progressive disclosure)',
    usage: 'tarmac schema [group | group.subcommand] [--json]',
    subcommands: [
      {
        name: 'schema',
        usage: 'tarmac schema [group | group.subcommand]',
        summary: 'Return compact command index by default, or full flags for a specific group/subcommand',
      },
    ],
  },
];

/** Level 0 compact top-level help (~25 lines). */
export function renderTopLevelHelp(): string {
  const lines = [
    'tarmac <group> [subcommand] [flags] [--json]',
    '',
    'Progressive discovery:',
    '  tarmac <group> --help                 Show subcommands & flags for one group',
    '  tarmac <group> <sub> --help           Show exact flags & examples for a subcommand',
    '  tarmac schema [group[.sub]] [--json]  Machine-readable CLI schema for AI agents',
    '',
    'Command groups:',
    ...COMMAND_GROUPS.map((group) => `  ${group.name.padEnd(10)} ${group.summary}`),
    '',
    'Global flags: --profile <local|cloud>  --workspace <name>  --json  --help|-h  --version|-v',
    'Tip: Pass device names or dev_xxx IDs interchangeably; set TARMAC_OUTPUT=json for default JSON.',
  ];
  return lines.join('\n');
}

function formatFlagLine(flag: FlagSpec): string {
  const meta: string[] = [flag.type];
  if (flag.required) meta.push('required');
  if (flag.default !== undefined) meta.push(`default=${String(flag.default)}`);
  if (flag.enum) meta.push(`enum=${flag.enum.join('|')}`);
  return `  ${flag.name.padEnd(18)} [${meta.join(', ')}] ${flag.description}`;
}

/** Level 1 scoped help for a specific command group or subcommand. */
export function renderCommandHelp(groupName: string, subName?: string): string | undefined {
  const group = COMMAND_GROUPS.find((entry) => entry.name === groupName);
  if (!group) return undefined;

  if (subName) {
    const sub = group.subcommands.find((entry) => entry.name === subName);
    if (sub) {
      const lines = [
        `${group.name} ${sub.name} — ${sub.summary}`,
        '',
        `Usage: ${sub.usage}`,
      ];
      if (sub.flags && sub.flags.length > 0) {
        lines.push('', 'Flags:', ...sub.flags.map(formatFlagLine));
      }
      lines.push('', 'Workspace flags:', ...WORKSPACE_FLAGS.map(formatFlagLine));
      if (sub.examples && sub.examples.length > 0) {
        lines.push('', 'Examples:', ...sub.examples.map((ex) => `  ${ex}`));
      }
      return lines.join('\n');
    }
  }

  const lines = [
    `${group.name} — ${group.summary}`,
    '',
    `Usage: ${group.usage}`,
    '',
    'Subcommands:',
    ...group.subcommands.map((sub) => `  ${sub.name.padEnd(10)} ${sub.usage}`),
    '',
    `Run \`tarmac ${group.name} <subcommand> --help\` or \`tarmac schema ${group.name}.<subcommand> --json\` for flag details.`,
  ];
  return lines.join('\n');
}

/** Level 2 progressive-disclosure JSON schema registry. */
export function getSchema(topic?: string): unknown {
  const clean = topic?.trim();
  if (!clean) {
    return {
      schemaVersion: 1,
      disclosure: 'Pass <group> or <group>.<subcommand> (e.g. `tarmac schema services.deploy`) for full flags.',
      globalFlags: WORKSPACE_FLAGS,
      groups: COMMAND_GROUPS.map((group) => ({
        name: group.name,
        summary: group.summary,
        usage: group.usage,
        subcommands: group.subcommands.map((sub) => sub.name),
      })),
    };
  }

  const parts = clean.split(/[.\s:]+/).filter(Boolean);
  const groupName = parts[0];
  const subName = parts[1];
  const group = COMMAND_GROUPS.find((entry) => entry.name === groupName);
  if (!group) {
    throw new Error(
      `Unknown schema topic "${clean}". Available groups: ${COMMAND_GROUPS.map((g) => g.name).join(', ')}`,
    );
  }
  if (subName) {
    const sub = group.subcommands.find((entry) => entry.name === subName);
    if (!sub) {
      throw new Error(
        `Unknown subcommand "${subName}" in "${group.name}". Available: ${group.subcommands.map((s) => s.name).join(', ')}`,
      );
    }
    return {
      schemaVersion: 1,
      group: group.name,
      subcommand: sub,
      globalFlags: WORKSPACE_FLAGS,
    };
  }
  return {
    schemaVersion: 1,
    group,
    globalFlags: WORKSPACE_FLAGS,
  };
}
