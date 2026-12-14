import { useCallback, useState } from "react";
import {
  describeActionError,
  type ActionCopy,
  type ActionFailureReason,
} from "./errors";

export type ActionResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: ActionFailureReason };

export interface AsyncAction {
  busy: boolean;
  message: string | null;
  error: string | null;
  setMessage: (message: string | null) => void;
  setError: (error: string | null) => void;
  reset: () => void;
  run: <T>(task: () => Promise<T>, copy: ActionCopy) => Promise<ActionResult<T>>;
}

/**
 * Owns the busy/message/error lifecycle shared by relay-backed actions. The
 * failure policy lives in `describeActionError`, so screens only supply their
 * contextual copy and any conflict refresh.
 */
export function useAsyncAction(onRelayUnavailable: () => void): AsyncAction {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reset = useCallback(() => {
    setMessage(null);
    setError(null);
  }, []);

  const run = useCallback(
    async <T>(task: () => Promise<T>, copy: ActionCopy): Promise<ActionResult<T>> => {
      setBusy(true);
      setMessage(null);
      setError(null);

      try {
        const value = await task();
        if (copy.success) {
          setMessage(copy.success);
        }
        return { ok: true, value };
      } catch (caught) {
        const failure = describeActionError(caught, copy);
        if (failure.relayUnavailable) {
          onRelayUnavailable();
        }
        if (failure.reason === "conflict") {
          try {
            await copy.onConflict?.();
          } catch {
            // The status message already explains the conflict.
          }
        }
        if (failure.reason === "not-found") {
          try {
            await copy.onNotFound?.();
          } catch {
            // The error message already explains the failure.
          }
        }
        if (failure.message !== null) {
          setMessage(failure.message);
        }
        if (failure.error !== null) {
          setError(failure.error);
        }
        return { ok: false, reason: failure.reason };
      } finally {
        setBusy(false);
      }
    },
    [onRelayUnavailable],
  );

  return { busy, message, error, setMessage, setError, reset, run };
}
