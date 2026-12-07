import React from 'react';

const STATUS_STYLE: Record<string, { dot: string; text: string; bg: string; label: string }> = {
  online: { dot: 'bg-[#10B981]', text: 'text-[var(--ok-text)]', bg: 'bg-[#10B981]/10 border-[#10B981]/30', label: 'ONLINE' },
  healthy: { dot: 'bg-[#10B981]', text: 'text-[var(--ok-text)]', bg: 'bg-[#10B981]/10 border-[#10B981]/30', label: 'HEALTHY' },
  sleeping: { dot: 'bg-[#64748B]', text: 'text-[var(--ink-secondary)]', bg: 'bg-[#64748B]/12 border-[#64748B]/30', label: 'SLEEPING' },
  starting: { dot: 'bg-[#F59E0B]', text: 'text-[var(--accent-text)]', bg: 'bg-[#F59E0B]/12 border-[#F59E0B]/35', label: 'STARTING' },
  degraded: { dot: 'bg-[#F59E0B]', text: 'text-[var(--accent-text)]', bg: 'bg-[#F59E0B]/12 border-[#F59E0B]/35', label: 'DEGRADED' },
  offline: { dot: 'bg-[#EF4444]', text: 'text-[var(--danger-text)]', bg: 'bg-[#EF4444]/10 border-[#EF4444]/30', label: 'OFFLINE' },
  unhealthy: { dot: 'bg-[#EF4444]', text: 'text-[var(--danger-text)]', bg: 'bg-[#EF4444]/10 border-[#EF4444]/30', label: 'UNHEALTHY' },
  stopped: { dot: 'bg-[#64748B]', text: 'text-[var(--ink-muted)]', bg: 'bg-[#64748B]/10 border-[#64748B]/25', label: 'STOPPED' },
  unknown: { dot: 'bg-[#64748B]', text: 'text-[var(--ink-muted)]', bg: 'bg-[#64748B]/10 border-[#64748B]/25', label: 'UNKNOWN' },
};

export function StatusBadge({ status }: { status: string }) {
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.unknown!;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono text-[11px] font-medium tracking-wider ${s.bg} ${s.text}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} />
      {s.label}
    </span>
  );
}

export function MetricBar({
  label,
  percent,
  detail,
  warnAt = 80,
}: {
  label: string;
  percent: number | null | undefined;
  detail?: string;
  warnAt?: number;
}) {
  const pct = percent == null ? null : Math.min(100, Math.max(0, percent));
  const barColor =
    pct == null
      ? 'bg-[var(--border-strong)]'
      : pct >= warnAt
        ? 'bg-[#EF4444]'
        : pct >= warnAt - 15
          ? 'bg-[#F59E0B]'
          : 'bg-[#10B981]';

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-[var(--ink-secondary)]">{label}</span>
        <span className="font-mono text-[var(--ink-primary)] tabular-nums">
          {pct == null ? '—' : `${pct.toFixed(0)}%`}
          {detail ? <span className="ml-1.5 text-[var(--ink-muted)]">{detail}</span> : null}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-track)]">
        <div
          className={`h-full transition-all duration-300 ${barColor}`}
          style={{ width: `${pct ?? 0}%` }}
        />
      </div>
    </div>
  );
}

export function ToggleSwitch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`inline-flex items-center gap-2 text-xs transition-opacity ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
    >
      <span
        className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors ${
          checked
            ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)]'
            : 'border-[var(--border-strong)] bg-[var(--bg-panel-elevated)]'
        }`}
      >
        <span
          className={`inline-block h-2.5 w-2.5 rounded-full transition-transform ${
            checked ? 'translate-x-3.5 bg-[var(--accent)]' : 'translate-x-0.5 bg-[var(--ink-muted)]'
          }`}
        />
      </span>
      {label ? <span className="text-[var(--ink-secondary)]">{label}</span> : null}
    </button>
  );
}
