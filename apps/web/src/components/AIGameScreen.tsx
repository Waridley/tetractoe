import { useEffect, useState } from "react";
import {
  applyMove,
  createInitialState,
  findWinningLine,
  pieceDescription,
  squareName,
  winningAttributeValue,
  winningLineLocation,
  type GameState,
} from "@tetractoe/rules";
import { chooseAiMove } from "../ai";
import { GameView } from "./GameView";
import type { Theme, ViewMode } from "../types";

const AI_PLAYER = 1 as const;
const HUMAN_PLAYER = 0 as const;

interface AIGameScreenProps {
  viewMode: ViewMode;
  theme: Theme;
  showLabels: boolean;
  onBack: () => void;
}

function aiStatus(
  state: GameState,
  pendingPlacement: number | null,
  selectedPiece: number | null,
  aiThinking: boolean,
): string {
  if (state.status === "won") {
    const winner = state.turn === AI_PLAYER ? "The AI" : "You";
    const verb = state.turn === AI_PLAYER ? "wins" : "win";
    const attribute = winningAttributeValue(state) ?? state.winnerAttribute;
    const location = winningLineLocation(state.winnerLine);
    return `Game over. ${winner} ${verb} with a ${attribute} line${location ? ` ${location}` : ""}.`;
  }

  if (state.status === "draw") {
    return "Game over. The board is full and no winning line exists — a draw.";
  }

  if (state.status === "forfeit") {
    return "Game over. The game ended in a forfeit.";
  }

  if (state.turn === AI_PLAYER || aiThinking) {
    return "AI is thinking…";
  }

  if (state.currentPiece === null) {
    if (selectedPiece !== null) {
      return `Your turn. Selected ${pieceDescription(selectedPiece)}. Press the ↑Send button to give it to the AI.`;
    }
    return "Your turn. Select an opening piece for the AI, then press the ↑Send button.";
  }

  if (pendingPlacement === null) {
    return "Your turn. Place the piece the AI handed you on an empty square.";
  }

  if (selectedPiece !== null) {
    return `Your turn. Piece placed at ${squareName(pendingPlacement)}; you can move it to another empty square. Press the ↑Send button to send ${pieceDescription(selectedPiece)} to the AI.`;
  }

  return `Your turn. Piece placed at ${squareName(pendingPlacement)}; you can move it to another empty square. Select a piece, then press the ↑Send button to send it to the AI.`;
}

export function AIGameScreen({
  viewMode,
  theme,
  showLabels,
  onBack,
}: AIGameScreenProps) {
  const [state, setState] = useState<GameState>(() => createInitialState());
  const [pendingPlacement, setPendingPlacement] = useState<number | null>(null);
  const [selectedPiece, setSelectedPiece] = useState<number | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [aiMessage, setAiMessage] = useState<string | null>(null);
  const [aiThinking, setAiThinking] = useState(false);

  useEffect(() => {
    if (state.status !== "active" || state.turn !== AI_PLAYER) {
      setAiThinking(false);
      return;
    }

    let cancelled = false;
    setAiThinking(true);

    const timer = window.setTimeout(() => {
      try {
        const move = chooseAiMove(state);
        const placedPiece = state.currentPiece;
        const next = applyMove(state, move);

        if (cancelled) {
          return;
        }

        setState(next);
        setHint(null);

        if (move.place !== null && placedPiece !== null) {
          const placement = `The AI placed ${pieceDescription(placedPiece)} at ${squareName(move.place)}`;
          if (next.status === "won" && next.turn === AI_PLAYER) {
            setAiMessage(`${placement} and won.`);
          } else if (next.status === "draw") {
            setAiMessage(`${placement}; the board is full.`);
          } else if (next.currentPiece !== null) {
            setAiMessage(
              `${placement} and handed you ${pieceDescription(next.currentPiece)}.`,
            );
          } else {
            setAiMessage(`${placement}.`);
          }
        }
      } catch (error) {
        if (!cancelled) {
          setHint(error instanceof Error ? error.message : "The AI could not move.");
        }
      } finally {
        if (!cancelled) {
          setAiThinking(false);
        }
      }
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [state]);

  function resetGame() {
    setState(createInitialState());
    setPendingPlacement(null);
    setSelectedPiece(null);
    setHint(null);
    setAiMessage(null);
    setAiThinking(false);
  }

  function commit(place: number | null, handoff: number | null) {
    try {
      const next = applyMove(state, { place, handoff });
      setState(next);
      setPendingPlacement(null);
      setSelectedPiece(null);
      setHint(null);
      setAiMessage(null);
    } catch (error) {
      setHint(error instanceof Error ? error.message : "That move is not legal.");
    }
  }

  function handlePlace(index: number) {
    if (
      state.status !== "active" ||
      state.turn !== HUMAN_PLAYER ||
      state.currentPiece === null
    ) {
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
    if (state.status !== "active" || state.turn !== HUMAN_PLAYER) {
      return;
    }
    if (state.currentPiece !== null && pendingPlacement === null) {
      return;
    }

    setSelectedPiece(piece);
    setHint(null);
  }

  function handleSubmit() {
    if (
      state.status !== "active" ||
      state.turn !== HUMAN_PLAYER ||
      selectedPiece === null
    ) {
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
          Back
        </button>
        <button type="button" className="secondary" onClick={resetGame}>
          New game
        </button>
      </div>

      <p className="muted">
        You play first. Select an opening piece to hand to the AI. The AI moves
        automatically after each of your turns.
      </p>

      {hint && (
        <p className="alert" role="alert">
          {hint}
        </p>
      )}

      <GameView
        title="Practice vs. AI"
        state={state}
        viewMode={viewMode}
        theme={theme}
        showLabels={showLabels}
        statusText={aiStatus(state, pendingPlacement, selectedPiece, aiThinking)}
        indicator={aiThinking ? "spinner" : "none"}
        pendingPlacement={pendingPlacement}
        selectedPiece={selectedPiece}
        myTurn={state.status === "active" && state.turn === HUMAN_PLAYER}
        onPlace={handlePlace}
        onSelect={handleSelect}
        onSubmit={handleSubmit}
        busy={aiThinking}
      />

      {aiMessage && state.status === "active" && !aiThinking && (
        <p className="muted" role="status" aria-live="polite">
          {aiMessage}
        </p>
      )}
    </>
  );
}
