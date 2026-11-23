import { useCallback, useEffect, useState } from "react";
import { applyMove, findWinningLine } from "@tetralattice/rules";
import type { GameState } from "@tetralattice/rules";
import { hashEnvelope, type MoveEnvelope } from "@tetralattice/crypto";
import { ApiError, getGame, postMove } from "../api";
import {
  createMoveEnvelope,
  loadGameState,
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
  const [busy, setBusy] = useState(false);
  const [pendingPlacement, setPendingPlacement] = useState<number | null>(null);
  const [selectedPiece, setSelectedPiece] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const detail = await getGame(gameId);
    const peer = peerPubkeyFor(detail.game, identity.publicKeyId);
    const loaded = await loadGameState(detail, identity, peer);
    setGame(detail.game);
    setPeerPubkey(peer);
    setState(loaded.state);
    setLatestEnvelope(loaded.latestEnvelope);
    setPendingPlacement(null);
    setSelectedPiece(null);
  }, [gameId, identity]);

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
    if (!game || !state || !peerPubkey || busy) {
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

      setState(next);
      setLatestEnvelope(envelope);
      setPendingPlacement(null);
      setSelectedPiece(null);
      setMessage("Move sent.");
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

  function handlePlace(index: number) {
    if (!state || state.currentPiece === null || state.status !== "active" || busy) {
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
    if (state === null || state.status !== "active" || busy) {
      return;
    }
    if (state.currentPiece !== null && pendingPlacement === null) {
      return;
    }
    setSelectedPiece(piece);
    setMessage(null);
  }

  function handleSubmit() {
    if (state === null || state.status !== "active" || busy || selectedPiece === null) {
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
  const status = busy
    ? "Sending move…"
    : statusText(state, myIndex, peerName, pendingPlacement, selectedPiece);

  return (
    <>
      <div className="toolbar">
        <button type="button" className="secondary" onClick={onBack}>
          Back
        </button>
        <button type="button" className="secondary" onClick={() => void refresh()}>
          Refresh
        </button>
        {peerPubkey && state.status !== "active" && (
          <button type="button" onClick={() => onRematch(peerPubkey, peerName)}>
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
        title={`Game with ${peerName}`}
        state={state}
        viewMode={viewMode}
        showLabels={showLabels}
        statusText={status}
        pendingPlacement={pendingPlacement}
        selectedPiece={selectedPiece}
        myTurn={state.turn === myIndex}
        onPlace={handlePlace}
        onSelect={handleSelect}
        onSubmit={handleSubmit}
        busy={busy}
      />
    </>
  );
}
