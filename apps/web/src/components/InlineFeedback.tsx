interface InlineFeedbackProps {
  error?: string | null;
  message?: string | null;
  className?: string;
}

/**
 * Contextual action feedback that sits next to the control it belongs to.
 * It renders nothing when there is no message, so it never leaves an empty gap.
 */
export function InlineFeedback({ error = null, message = null, className = "" }: InlineFeedbackProps) {
  if (!error && !message) {
    return null;
  }

  return (
    <div className={className || undefined}>
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : (
        <p className="notice" role="status" aria-live="polite">
          {message}
        </p>
      )}
    </div>
  );
}
