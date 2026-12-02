import type { VerifiedInvite } from "../invite";
import { Throbber } from "./Throbber";

interface JoinScreenProps {
  invite: VerifiedInvite;
  busy: boolean;
  error: string | null;
  onAccept: () => void;
  onCancel: () => void;
}

export function JoinScreen({ invite, busy, error, onAccept, onCancel }: JoinScreenProps) {
  return (
    <div>
      <section className="join-card" aria-labelledby="join-heading">
        <div className="toolbar">
          <button type="button" onClick={onAccept} disabled={busy}>
            Accept invite and start game
          </button>
          <button type="button" className="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        </div>

        <h2 id="join-heading">Join {invite.name}</h2>
        <p>
          This invite is signed by <strong>{invite.name}</strong>.
        </p>
        <p className="fingerprint">Key fingerprint: {invite.fingerprint}</p>
        <p className="muted">
          Accepting creates a game between you and {invite.name}. You can rematch later from your contacts.
        </p>

        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}

        {busy && <Throbber label="Creating game…" />}
      </section>
    </div>
  );
}
