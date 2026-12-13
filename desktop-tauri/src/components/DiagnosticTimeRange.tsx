import { DIAGNOSTIC_RANGES, type DiagnosticHours } from "../lib/diagnostics";

export function DiagnosticTimeRange({ hours, onChange, disabled }: {
  hours: DiagnosticHours;
  onChange: (value: DiagnosticHours) => void;
  disabled?: boolean;
}) {
  return <label className="lindo-diagnostic-range">
    时间范围
    <select aria-label="时间范围" value={hours} disabled={disabled}
      onChange={event => {
        const choice = DIAGNOSTIC_RANGES.find(([value]) => value === Number(event.currentTarget.value));
        if (choice) onChange(choice[0]);
      }}>
      {DIAGNOSTIC_RANGES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
  </label>;
}
