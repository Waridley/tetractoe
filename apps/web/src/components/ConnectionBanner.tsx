import { StatusIndicator } from "./StatusIndicator";

interface ConnectionBannerProps {
  offline: boolean;
  connecting: boolean;
  onRetry: () => void;
}

/**
 * The single, always-present connection banner. It reserves its own height so
 * losing or regaining the connection cannot move the rest of the page.
 */
export function ConnectionBanner({ offline, connecting, onRetry }: ConnectionBannerProps) {
  const stateClass = offline
    ? " notice connection-offline"
    : connecting
      ? " connection-connecting"
      : " connection-online";

  return (
    <div
      className={`connection-banner${stateClass}`}
      role="status"
      aria-live="polite"
    >
      {offline ? (
        <>
          <span>You&apos;re offline.</span>
          <button type="button" className="secondary" onClick={onRetry}>
            Try again
          </button>
        </>
      ) : (
        <>
          <StatusIndicator state={connecting ? "spinner" : "check"} />
          <span className={connecting ? "refresh-status" : undefined}>
            {connecting ? "Connecting…" : "Connected"}
          </span>
        </>
      )}
    </div>
  );
}
