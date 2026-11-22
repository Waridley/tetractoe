import { useState } from "react";
import { applyMove, createInitialState, findWinningLine, squareName } from "@tetralattice/rules";
import type { GameState } from "@tetralattice/rules";
import { GameView } from "./GameView";

interface LocalGameScreenProps {
  viewMode: "2d" | "3d";
  showLabels: boolean;
  onBack: () => void;
}

function localStatus(state: GameState, pendingPlacement: number | null): string {
  if (state.status === "won") {
    const winner = state.turn + 1;
    const line = state.winnerLine?.map(squareName).join(", ") ?? "";
    return `Game over. Player ${winner} wins with a ${state.winnerAttribute} line at ${line}.`;
  }
  if (state.status === "draw") {
    return "Game over. The board is full and no winning line exists — a draw.";
  }

  const player = state.turn + 1;
  const opponent = state.turn === 0 ? 2 : 1;

  if (state.currentPiece === null) {
    return `Player ${player}'s turn. Choose an opening piece for Player ${opponent}.`;
  }
  if (pendingPlacement !== null) {
    return `Player ${player}'s turn. Placement selected at ${squareName(pendingPlacement)}. Choose a piece to hand to Player ${opponent}.`;
  }
  return `Player ${player}'s turn. Place the handed piece, then choose a piece for Player ${opponent}.`;
}

export function LocalGameScreen({ viewMode, showLabels, onBack }: LocalGameScreenProps) {
  const [state, setState] = useState<GameState>(() => createInitialState());
  const [pendingPlacement, setPendingPlacement] = useState<number | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  function commit(place: number | null, handoff: number | null) {
    try {
      const next = applyMove(state, { place, handoff });
      setState(next);
      setPendingPlacement(null);
      setHint(null);
    } catch (error) {
      setHint(error instanceof Error ? error.message : "That move is not legal.");
    }
  }

  function handlePlace(index: number) {
    if (state.currentPiece === null || state.status !== "active" || pendingPlacement !== null) {
      return;
    }

    const boardAfter = [...state.board];
    boardAfter[index] = state.currentPiece;
    const winner = findWinningLine(boardAfter);
    const full = boardAfter.every((piece) => piece !== null);

    if (winner || full) {
      commit(index, null);
      return;
    }

    setPendingPlacement(index);
    setHint(null);
  }

  function handleChoose(piece: number) {
    if (state.currentPiece === null) {
      commit(null, piece);
      return;
    }
    if (pendingPlacement === null) {
      setHint("Place the current piece on an empty square first.");
      return;
    }
    commit(pendingPlacement, piece);
  }

  return (
    <>
      <div className="toolbar">
        <button type="button" className="secondary" onClick={onBack}>
          Back
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setState(createInitialState());
            setPendingPlacement(null);
            setHint(null);
          }}
        >
          Reset practice game
        </button>
      </div>

      {hint && (
        <p className="alert" role="alert">
          {hint}
        </p>
      )}

      <GameView
        title="Local practice"
        state={state}
        viewMode={viewMode}
        showLabels={showLabels}
        statusText={localStatus(state, pendingPlacement)}
        pendingPlacement={pendingPlacement}
        myTurn={state.status === "active"}
        onPlace={handlePlace}
        onChoose={handleChoose}
        busy={false}
      />
    </>
  );
}
