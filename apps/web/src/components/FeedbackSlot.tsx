interface FeedbackSlotProps {
  error?: string | null;
  message?: string | null;
  className?: string;
}

/**
 * Reserves a fixed place for short action feedback. Errors take priority over
 * informational messages, and the empty slot still occupies its height so the
 * surrounding layout does not move when a message appears.
 */
export function FeedbackSlot({ error = null, message = null, className = "" }: FeedbackSlotProps) {
  return (
    <div className={`feedback-slot${className ? ` ${className}` : ""}`}>
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : message ? (
        <p className="notice" role="status" aria-live="polite">
          {message}
        </p>
      ) : null}
    </div>
  );
}
