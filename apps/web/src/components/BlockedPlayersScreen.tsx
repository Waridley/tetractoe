import { useCallback, useEffect, useState } from "react";
import {
  deleteRestriction,
  getRestrictions,
  type MatchRestriction,
} from "../api";
import { describeActionError } from "../errors";
import {
  displayNameKey,
  duplicateDisplayNameKeys,
  shortPlayerId,
} from "../playerId";
import type { Contact, StoredIdentity } from "../storage";
import { CardSkeleton } from "./LoadingSkeleton";
import { InlineFeedback } from "./InlineFeedback";
import { ScreenStatus } from "./ScreenStatus";

interface BlockedPlayersScreenProps {
  identity: StoredIdentity;
  contacts: Contact[];
  offline: boolean;
  relayReady: boolean;
  onBack: () => void;
  onRelayUnavailable: () => void;
}

export function BlockedPlayersScreen({
  identity,
  contacts,
  offline,
  relayReady,
  onBack,
  onRelayUnavailable,
}: BlockedPlayersScreenProps) {
  const [restrictions, setRestrictions] = useState<MatchRestriction[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unblockError, setUnblockError] = useState<string | null>(null);
  const [unblockStatus, setUnblockStatus] = useState<string | null>(null);
  const [unblocking, setUnblocking] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      setRestrictions(await getRestrictions());
    } catch (caught) {
      const failure = describeActionError(caught, {
        offline: "You're offline. Reconnect to load blocked players.",
        fallback: "Could not load blocked players.",
      });
      if (failure.relayUnavailable) {
        onRelayUnavailable();
      }
      setError(failure.error);
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }, [onRelayUnavailable]);

  useEffect(() => {
    if (!relayReady) {
      return;
    }
    void refresh();
  }, [refresh, relayReady]);

  const duplicateNames = duplicateDisplayNameKeys(contacts);
  const blockedRestrictions = restrictions.filter(
    (restriction) =>
      restriction.blocker === identity.publicKeyId &&
      restriction.expiresAt === null,
  );
  const loadingList = loading && relayReady;

  async function unblock(restriction: MatchRestriction) {
    const contact = contacts.find((item) => item.pubkey === restriction.blocked);
    const name = contact?.name ?? "This player";
    setUnblockError(null);
    setUnblockStatus(null);
    setUnblocking(restriction.blocked);
    try {
      await deleteRestriction(restriction.blocked);
      setRestrictions((current) =>
        current.filter(
          (item) =>
            !(
              item.blocker === identity.publicKeyId &&
              item.blocked === restriction.blocked
            ),
        ),
      );
      setUnblockStatus(`${name} can start new matches with you again.`);
    } catch (caught) {
      const failure = describeActionError(caught, {
        offline: "You're offline. Try again when connected.",
        fallback: "Could not unblock this player.",
      });
      if (failure.relayUnavailable) {
        onRelayUnavailable();
      }
      setUnblockError(failure.message ?? failure.error);
    } finally {
      setUnblocking(null);
    }
  }

  return (
    <div>
      <div className="toolbar">
        <button type="button" className="secondary" onClick={onBack}>
          <span aria-hidden="true">←</span> Back
        </button>
      </div>

      <section className="join-card" aria-labelledby="blocked-heading">
        <h2 id="blocked-heading">Blocked Players</h2>
        <p className="muted">
          These players cannot start new matches with you until you unblock them.
        </p>

        <ScreenStatus
          indicator={
            offline
              ? "none"
              : loading || refreshing
                ? "spinner"
                : relayReady
                  ? "check"
                  : "none"
          }
          text={
            offline
              ? "You're offline. Blocked players can't be updated right now."
              : !relayReady
                ? "Connecting…"
                : loading
                  ? "Loading blocked players…"
                  : refreshing
                    ? "Updating blocked players…"
                    : "Blocked players are up to date."
          }
          error={error}
        />

        {loadingList ? (
          <CardSkeleton />
        ) : error ? null : blockedRestrictions.length === 0 ? (
          <p className="muted">
            {relayReady
              ? "No blocked players."
              : offline
                ? "Blocked players are unavailable while you're offline."
                : "Connecting…"}
          </p>
        ) : (
          <ul className="card-list">
            {blockedRestrictions.map((restriction) => {
              const contact = contacts.find(
                (item) => item.pubkey === restriction.blocked,
              );
              return (
                <li key={restriction.blocked} className="contact-card">
                  <div>
                    <strong>
                      {contact?.name ?? "Unknown player"}
                      {contact &&
                        duplicateNames.has(displayNameKey(contact.name)) && (
                          <span className="player-suffix">
                            {" "}
                            ({shortPlayerId(contact.pubkey)})
                          </span>
                        )}
                    </strong>
                  </div>
                  <button
                    type="button"
                    className="secondary"
                    disabled={unblocking === restriction.blocked}
                    onClick={() => void unblock(restriction)}
                  >
                    {unblocking === restriction.blocked ? "Unblocking…" : "Unblock"}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <InlineFeedback
          error={unblockError}
          message={unblockStatus}
          className="inline-feedback"
        />
      </section>
    </div>
  );
}
