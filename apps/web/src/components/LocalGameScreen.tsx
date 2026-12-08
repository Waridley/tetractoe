import { useState } from "react";
import {
  applyMove,
  createInitialState,
  findWinningLine,
  pieceDescription,
  squareName,
  winningAttributeValue,
  winningLineLocation,
} from "@tetractoe/rules";
import type { GameState } from "@tetractoe/rules";
import { GameView } from "./GameView";
import type { Theme, ViewMode } from "../types";

interface LocalGameScreenProps {
  viewMode: ViewMode;
  onViewModeChange: (viewMode: ViewMode) => void;
  theme: Theme;
  showLabels: boolean;
  onBack: () => void;
}

function localStatus(state: GameState, pendingPlacement: number | null, selectedPiece: number | null): string {
  if (state.status === "won") {
    const winner = state.turn + 1;
    const attribute = winningAttributeValue(state) ?? state.winnerAttribute;
    const location = winningLineLocation(state.winnerLine);
    return `Game over. Player ${winner} wins with a ${attribute} line${location ? ` ${location}` : ""}.`;
  }
  if (state.status === "draw") {
    return "Game over. The board is full and no winning line exists — a draw.";
  }
  if (state.status === "forfeit") {
    return "Game over. A player forfeited.";
  }

  const player = state.turn + 1;
  const opponent = state.turn === 0 ? 2 : 1;

  if (state.currentPiece === null) {
    if (selectedPiece !== null) {
      return `Player ${player}'s turn. Selected ${pieceDescription(selectedPiece)}. Press the ↑Send button to give it to Player ${opponent}.`;
    }
    return `Player ${player}'s turn. Select an opening piece for Player ${opponent}, then press the ↑Send button.`;
  }
  if (pendingPlacement === null) {
    return `Player ${player}'s turn. Place the handed piece on an empty square.`;
  }
  if (selectedPiece !== null) {
    return `Player ${player}'s turn. Piece placed at ${squareName(pendingPlacement)}; you can move it to another empty square. Press the ↑Send button to send ${pieceDescription(selectedPiece)} to Player ${opponent}.`;
  }
  return `Player ${player}'s turn. Piece placed at ${squareName(pendingPlacement)}; you can move it to another empty square. Select a piece, then press the ↑Send button to send it to Player ${opponent}.`;
}

export function LocalGameScreen({
  viewMode,
  onViewModeChange,
  theme,
  showLabels,
  onBack,
}: LocalGameScreenProps) {
  const [state, setState] = useState<GameState>(() => createInitialState());
  const [pendingPlacement, setPendingPlacement] = useState<number | null>(null);
  const [selectedPiece, setSelectedPiece] = useState<number | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  function commit(place: number | null, handoff: number | null) {
    try {
      const next = applyMove(state, { place, handoff });
      setState(next);
      setPendingPlacement(null);
      setSelectedPiece(null);
      setHint(null);
    } catch (error) {
      setHint(error instanceof Error ? error.message : "That move is not legal.");
    }
  }

  function handlePlace(index: number) {
    if (state.currentPiece === null || state.status !== "active") {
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

  function handleSelect(piece: number) {
    if (state.status !== "active") {
      return;
    }
    if (state.currentPiece !== null && pendingPlacement === null) {
      return;
    }
    setSelectedPiece(piece);
    setHint(null);
  }

  function handleSubmit() {
    if (state.status !== "active" || selectedPiece === null) {
      return;
    }

    if (state.currentPiece === null) {
      commit(null, selectedPiece);
      return;
    }

    if (pendingPlacement === null) {
      setHint("Place the current piece on an empty square first.");
      return;
    }

    commit(pendingPlacement, selectedPiece);
  }

  return (
    <>
      <div className="toolbar">
        <button type="button" className="secondary" onClick={onBack}>
          <span aria-hidden="true">←</span> Back
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setState(createInitialState());
            setPendingPlacement(null);
            setSelectedPiece(null);
            setHint(null);
          }}
        >
          Reset offline game
        </button>
      </div>

      <GameView
        title="Offline Game"
        state={state}
        viewMode={viewMode}
        onViewModeChange={onViewModeChange}
        theme={theme}
        showLabels={showLabels}
        statusText={localStatus(state, pendingPlacement, selectedPiece)}
        statusError={hint}
        pendingPlacement={pendingPlacement}
        selectedPiece={selectedPiece}
        myTurn={state.status === "active"}
        onPlace={handlePlace}
        onSelect={handleSelect}
        onSubmit={handleSubmit}
        busy={false}
      />
    </>
  );
}
