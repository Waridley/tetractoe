import { ApiError, isRelayUnavailable, matchBlockedMessage } from "./api";

export type ActionFailureReason =
  | "blocked"
  | "offline"
  | "conflict"
  | "not-found"
  | "rate-limited"
  | "failed";

export interface ActionCopy {
  /** Player-facing copy when the relay cannot be reached. */
  offline: string;
  /** Fallback when the failure has no useful player-facing message. */
  fallback: string;
  /** Non-blocking success copy, when the action does not set its own. */
  success?: string;
  /** Copy for a 409; when omitted, a 409 is treated as a normal failure. */
  conflict?: string;
  /** Error copy for a 404; when omitted, a 404 is treated as a normal failure. */
  notFound?: string;
  /**
   * Surface the relay's own message for 4xx responses. Only use this for
   * actions whose relay errors are written for players.
   */
  serverMessage?: boolean;
  onConflict?: () => void | Promise<void>;
  onNotFound?: () => void | Promise<void>;
}

export interface ActionFailure {
  reason: ActionFailureReason;
  /** Non-blocking feedback, shown beside the action. */
  message: string | null;
  /** Blocking feedback, shown as an alert. */
  error: string | null;
  relayUnavailable: boolean;
}

function relayMessage(error: ApiError): string | null {
  const body = error.body;
  if (!body || typeof body !== "object") {
    return null;
  }
  const message = (body as { error?: unknown }).error;
  return typeof message === "string" && message.trim() ? message : null;
}

/**
 * Errors thrown by this app are already written for players. Relay failures
 * are not: most relay messages describe envelope checks and are deliberately
 * replaced with the caller's contextual fallback.
 */
export function errorText(caught: unknown, fallback: string): string {
  if (caught instanceof ApiError) {
    if (caught.status === 429) {
      return relayMessage(caught) ?? fallback;
    }
    return fallback;
  }
  if (caught instanceof Error && caught.message.trim()) {
    return caught.message;
  }
  return fallback;
}

/**
 * The single policy for action failures:
 * blocked and offline are status messages, conflicts are contextual status
 * messages, and everything else is a retryable error. Rate limits always use
 * the relay's own player-facing copy.
 */
export function describeActionError(
  caught: unknown,
  copy: ActionCopy,
): ActionFailure {
  const blocked = matchBlockedMessage(caught);
  if (blocked) {
    return { reason: "blocked", message: blocked, error: null, relayUnavailable: false };
  }

  if (isRelayUnavailable(caught)) {
    return {
      reason: "offline",
      message: copy.offline,
      error: null,
      relayUnavailable: true,
    };
  }

  if (caught instanceof ApiError) {
    if (caught.status === 409 && copy.conflict) {
      return {
        reason: "conflict",
        message: copy.conflict,
        error: null,
        relayUnavailable: false,
      };
    }
    if (caught.status === 404 && copy.notFound) {
      return {
        reason: "not-found",
        message: null,
        error: copy.notFound,
        relayUnavailable: false,
      };
    }
    if (
      caught.status === 429 ||
      (copy.serverMessage && caught.status >= 400 && caught.status < 500)
    ) {
      const message = relayMessage(caught);
      if (message) {
        return {
          reason: caught.status === 429 ? "rate-limited" : "failed",
          message: null,
          error: message,
          relayUnavailable: false,
        };
      }
    }
  }

  return {
    reason: "failed",
    message: null,
    error: errorText(caught, copy.fallback),
    relayUnavailable: false,
  };
}
