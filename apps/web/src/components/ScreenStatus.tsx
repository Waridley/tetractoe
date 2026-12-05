import { StatusIndicator, type StatusIndicatorState } from "./StatusIndicator";

interface ScreenStatusProps {
  indicator?: StatusIndicatorState;
  text: string;
  pendingLabel?: string | null;
  className?: string;
}

/**
 * A status line that is always present in a screen. Keeping the line mounted
 * prevents loading and connection text from pushing the rest of the page down.
 */
export function ScreenStatus({
  indicator = "none",
  text,
  pendingLabel = null,
  className = "",
}: ScreenStatusProps) {
  return (
    <p
      className={`${className ? `${className} ` : ""}status-text screen-status`}
      role="status"
      aria-live="polite"
    >
      <StatusIndicator state={indicator} />
      <span className={`status-copy${pendingLabel ? " refresh-status" : ""}`}>
        {pendingLabel ?? text}
      </span>
    </p>
  );
}
