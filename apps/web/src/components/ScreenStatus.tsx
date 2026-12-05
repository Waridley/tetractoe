import type { ReactNode } from "react";
import { StatusIndicator, type StatusIndicatorState } from "./StatusIndicator";

interface ScreenStatusProps {
  indicator?: StatusIndicatorState;
  text: string;
  pendingLabel?: string | null;
  className?: string;
  error?: string | null;
  action?: ReactNode;
}

/**
 * The single status bar for a screen. It always carries the most important
 * message: an error first, then a pending label, then the normal status copy.
 */
export function ScreenStatus({
  indicator = "none",
  text,
  pendingLabel = null,
  className = "",
  error = null,
  action = null,
}: ScreenStatusProps) {
  const classes = [error ? "alert" : className, "status-text screen-status"]
    .filter(Boolean)
    .join(" ");

  return (
    <p
      className={classes}
      role={error ? "alert" : "status"}
      aria-live={error ? "assertive" : "polite"}
    >
      {!error && <StatusIndicator state={indicator} />}
      <span className={`status-copy${!error && pendingLabel ? " refresh-status" : ""}`}>
        {error ?? pendingLabel ?? text}
      </span>
      {action}
    </p>
  );
}
