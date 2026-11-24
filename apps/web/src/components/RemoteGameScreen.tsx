import { useCallback, useEffect, useState } from "react";
import { applyMove, findWinningLine } from "@tetralattice/rules";
import type { GameState } from "@tetralattice/rules";
import { hashEnvelope, type MoveEnvelope } from "@tetralattice/crypto";
import { ApiError, closeGame, getGame, postMove } from "../api";
import {
  createMoveEnvelope,
  loadGameState,
  loadPeerDisplayName,
  peerPubkeyFor,
  playerIndexFor,
  statusText,
} from "../game";
import type { GameMeta } from "../api";
import type { StoredIdentity } from "../storage";
import { GameView } from "./GameView";

interface RemoteGameScreenProps {
  identity: StoredIdentity;
  gameId: string;
  peerName: string;
  viewMode: "2d" | "3d";
  showLabels: boolean;
  onBack: () => void;
  onRematch: (peerPubkey: string, peerName: string) => void;
}

export function RemoteGameScreen({
  identity,
  gameId,
  peerName,
  viewMode,
  showLabels,
  onBack,
  onRematch,
}: RemoteGameScreenProps) {
  const [game, setGame] = useState<GameMeta | null>(null);
  const [state, setState] = useState<GameState | null>(null);
  const [latestEnvelope, setLatestEnvelope] = useState<MoveEnvelope | null>(null);
  const [peerPubkey, setPeerPubkey] = useState<string | null>(null);
  const [peerDisplayName, setPeerDisplayName] = useState(peerName);
  const [busy, setBusy] = useState(false);
  const [pendingPlacement, setPendingPlacement] = useState<number | null>(null);
  const [selectedPiece, setSelectedPiece] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const detail = await getGame(gameId);
    const peer = peerPubkeyFor(detail.game, identity.publicKeyId);
    const loaded = await loadGameState(detail, identity, peer);
    let remoteName = peerName;
    try {
      remoteName = (await loadPeerDisplayName(detail, identity, peer)) ?? peerName;
    } catch {
      // Keep the locally known name if the remote profile cannot be read.
    }
    let gameMeta = detail.game;
    if (loaded.state.status !== "active" && !gameMeta.closedAt) {
      try {
        gameMeta = await closeGame(gameMeta.id);
      } catch {
        // Closing is metadata only; the finished game can still be displayed.
      }
    }
    setGame(gameMeta);
    setPeerPubkey(peer);
    setPeerDisplayName(remoteName);
    setState(loaded.state);
    setLatestEnvelope(loaded.latestEnvelope);
    setPendingPlacement(null);
    setSelectedPiece(null);
  }, [gameId, identity, peerName]);

  useEffect(() => {
    let cancelled = false;

    async function tick() {
      if (busy || pendingPlacement !== null || selectedPiece !== null) {
        return;
      }
      try {
        await refresh();
        if (!cancelled) {
          setError(null);
        }
      } catch (caught) {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : "Could not load the game.");
        }
      }
    }

    void tick();
    const timer = window.setInterval(() => {
      void tick();
    }, 5000);
    window.addEventListener("focus", tick);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [busy, pendingPlacement, selectedPiece, refresh]);

  async function commit(place: number | null, handoff: number | null) {
    if (!game || game.closedAt || !state || !peerPubkey || busy) {
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      const next = applyMove(state, { place, handoff });
      const previousHash = latestEnvelope ? await hashEnvelope(latestEnvelope) : game.genesisHash;
      const envelope = await createMoveEnvelope(game, next, identity, peerPubkey, previousHash);
      await postMove(game.id, envelope);

      let notice = "Move sent.";
      if (next.status !== "active" && !game.closedAt) {
        try {
          const closed = await closeGame(game.id);
          setGame(closed);
          notice = "Game ended and moved to the log.";
        } catch {
          notice = "Game ended, but the game log could not be updated.";
        }
      }

      setState(next);
      setLatestEnvelope(envelope);
      setPendingPlacement(null);
      setSelectedPiece(null);
      setMessage(notice);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setMessage("Another move arrived first. Refreshing the game.");
        try {
          await refresh();
        } catch {
          setError("Could not refresh the game.");
        }
      } else {
        setError(caught instanceof Error ? caught.message : "Could not send the move.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function forfeit() {
    if (!game || game.closedAt || !state || !peerPubkey || busy || state.status !== "active") {
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      const myIndex = playerIndexFor(game, identity.publicKeyId);
      const next = applyMove(state, { place: null, handoff: null, forfeitBy: myIndex });
      const previousHash = latestEnvelope ? await hashEnvelope(latestEnvelope) : game.genesisHash;
      const envelope = await createMoveEnvelope(game, next, identity, peerPubkey, previousHash);
      await postMove(game.id, envelope);

      let notice = "You forfeited the game.";
      if (!game.closedAt) {
        try {
          const closed = await closeGame(game.id);
          setGame(closed);
          notice = "You forfeited. The game has been moved to the log.";
        } catch {
          notice = "You forfeited, but the game log could not be updated.";
        }
      }

      setState(next);
      setLatestEnvelope(envelope);
      setPendingPlacement(null);
      setSelectedPiece(null);
      setMessage(notice);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setMessage("Another move arrived first. Refreshing the game.");
        try {
          await refresh();
        } catch {
          setError("Could not refresh the game.");
        }
      } else {
        setError(caught instanceof Error ? caught.message : "Could not forfeit the game.");
      }
    } finally {
      setBusy(false);
    }
  }

  function handlePlace(index: number) {
    if (!game || game.closedAt || !state || state.currentPiece === null || state.status !== "active" || busy) {
      return;
    }

    const boardAfter = [...state.board];
    boardAfter[index] = state.currentPiece;
    const winner = findWinningLine(boardAfter);
    const full = boardAfter.every((piece) => piece !== null);

    if (winner || full) {
      setPendingPlacement(index);
      void commit(index, null);
      return;
    }

    setPendingPlacement(index);
    setMessage(null);
  }

  function handleSelect(piece: number) {
    if (!game || game.closedAt || state === null || state.status !== "active" || busy) {
      return;
    }
    if (state.currentPiece !== null && pendingPlacement === null) {
      return;
    }
    setSelectedPiece(piece);
    setMessage(null);
  }

  function handleSubmit() {
    if (!game || game.closedAt || state === null || state.status !== "active" || busy || selectedPiece === null) {
      return;
    }

    if (state.currentPiece === null) {
      void commit(null, selectedPiece);
      return;
    }

    if (pendingPlacement === null) {
      setMessage("Place the current piece on an empty square first.");
      return;
    }

    void commit(pendingPlacement, selectedPiece);
  }

  if (error) {
    return (
      <section className="game">
        <p className="alert" role="alert">
          {error}
        </p>
        <div className="toolbar">
          <button type="button" className="secondary" onClick={onBack}>
            Back
          </button>
          <button type="button" onClick={() => void refresh()}>
            Retry
          </button>
        </div>
      </section>
    );
  }

  if (!game || !state) {
    return (
      <section className="game">
        <p role="status" aria-live="polite">
          Loading game…
        </p>
        <button type="button" className="secondary" onClick={onBack}>
          Back
        </button>
      </section>
    );
  }

  const myIndex = playerIndexFor(game, identity.publicKeyId);
  const archived = Boolean(game.closedAt && state.status === "active");
  const status = busy
    ? "Sending move…"
    : archived
      ? "This game was archived because a newer game exists with this player."
      : statusText(state, myIndex, peerDisplayName, pendingPlacement, selectedPiece);

  return (
    <>
      <div className="toolbar">
        <button type="button" className="secondary" onClick={onBack}>
          Back
        </button>
        <button type="button" className="secondary" onClick={() => void refresh()}>
          Refresh
        </button>
        {state.status === "active" && !archived && (
          <button
            type="button"
            className="danger-button"
            disabled={busy}
            onClick={() => void forfeit()}
          >
            Forfeit
          </button>
        )}
        {peerPubkey && (state.status !== "active" || archived) && (
          <button type="button" onClick={() => onRematch(peerPubkey, peerDisplayName)}>
            Rematch
          </button>
        )}
      </div>

      {message && (
        <p className="notice" role="status" aria-live="polite">
          {message}
        </p>
      )}

      <GameView
        title={`Game with ${peerDisplayName}`}
        state={state}
        viewMode={viewMode}
        showLabels={showLabels}
        statusText={status}
        pendingPlacement={pendingPlacement}
        selectedPiece={selectedPiece}
        myTurn={state.turn === myIndex && !archived}
        onPlace={handlePlace}
        onSelect={handleSelect}
        onSubmit={handleSubmit}
        busy={busy}
        archived={archived}
      />
    </>
  );
}
