import React, { useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';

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

export function MarqueeCopyText({
  text,
  className = '',
  onCopied,
}: {
  text: string;
  className?: string;
  onCopied?: (value: string) => void;
}) {
  const containerRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [overflowPx, setOverflowPx] = useState(0);
  const [copied, setCopied] = useState(false);

  const handleMouseEnter = () => {
    const container = containerRef.current;
    const inner = textRef.current;
    if (container && inner) {
      const diff = Math.ceil(inner.scrollWidth - container.clientWidth);
      setOverflowPx(diff > 2 ? diff : 0);
    } else {
      setOverflowPx(0);
    }
    setHovered(true);
  };

  const handleMouseLeave = () => {
    setHovered(false);
    setOverflowPx(0);
  };

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
      onCopied?.(text);
    } catch {
      // Clipboard write may fail in restricted contexts
    }
  };

  const scrolling = hovered && overflowPx > 0;
  const marqueeStyle = scrolling
    ? ({
        '--marquee-shift': `-${overflowPx + 8}px`,
        '--marquee-duration': `${Math.max(2.6, Math.min(14, overflowPx / 42 + 1.5)).toFixed(2)}s`,
      } as React.CSSProperties)
    : undefined;

  return (
    <button
      type="button"
      title={text}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onClick={(e) => void handleClick(e)}
      className={`group relative flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 text-left ${className}`}
    >
      <span ref={containerRef} className="block min-w-0 flex-1 overflow-hidden whitespace-nowrap">
        <span
          ref={textRef}
          style={marqueeStyle}
          className={scrolling ? 'inline-block whitespace-nowrap tarmac-marquee-active' : 'block truncate'}
        >
          {text}
        </span>
      </span>
      <span
        className={`shrink-0 transition-opacity ${
          copied
            ? 'text-[var(--ok-text)] opacity-100'
            : 'text-[var(--ink-muted)] opacity-0 group-hover:opacity-100'
        }`}
      >
        {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      </span>
    </button>
  );
}
