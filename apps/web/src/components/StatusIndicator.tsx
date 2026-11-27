export type StatusIndicatorState = "spinner" | "check" | "none";

interface StatusIndicatorProps {
  state: StatusIndicatorState;
}

export function StatusIndicator({ state }: StatusIndicatorProps) {
  return (
    <span className="status-indicator" aria-hidden="true">
      {state === "spinner" && <span className="throbber" />}
      {state === "check" && <span className="checkmark">✓</span>}
    </span>
  );
}
