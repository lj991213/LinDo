import { DIAGNOSTIC_RANGES, type DiagnosticHours } from "../lib/diagnostics";

export function DiagnosticTimeRange({ hours, onChange, disabled }: {
  hours: DiagnosticHours;
  onChange: (value: DiagnosticHours) => void;
  disabled?: boolean;
}) {
  return (
    <div className="lindo-diagnostic-range">
      <span className="lindo-diagnostic-range-label">时间范围</span>
      <div className="lindo-diagnostic-range-grid" role="radiogroup" aria-label="时间范围">
        {DIAGNOSTIC_RANGES.map(([value, label]) => {
          const active = hours === value;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled}
              onClick={() => onChange(value)}
              className={"lindo-interactive lindo-diagnostic-range-chip" + (active ? " is-active" : "")}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
