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
  type Move,
  type Player,
} from "@tetractoe/rules";
import {
  AUTOMA_DIFFICULTIES,
  chooseAutomaMove,
  choosePracticeFirstPlayer,
  DEFAULT_AUTOMA_DIFFICULTY,
  nextPracticeFirstPlayer,
  normalizeAutomaDifficulty,
  usesCompleteSearch,
  type AutomaDifficulty,
} from "../automa";
import { choosePerfectMove } from "../automaWorker";
import { GameView } from "./GameView";
import type { Theme, ViewMode } from "../types";

const AUTOMA_PLAYER = 1 as const;
const HUMAN_PLAYER = 0 as const;
const DIFFICULTY_KEY = "tetractoe.practice.difficulty";

function loadDifficulty(): AutomaDifficulty {
  try {
    return normalizeAutomaDifficulty(localStorage.getItem(DIFFICULTY_KEY));
  } catch {
    return DEFAULT_AUTOMA_DIFFICULTY;
  }
}

interface AutomaGameScreenProps {
  viewMode: ViewMode;
  onViewModeChange: (viewMode: ViewMode) => void;
  theme: Theme;
  showLabels: boolean;
  onBack: () => void;
}

function automaStatus(
  state: GameState,
  pendingPlacement: number | null,
  selectedPiece: number | null,
  automaThinking: boolean,
): string {
  if (state.status === "won") {
    const winner = state.turn === AUTOMA_PLAYER ? "The Automa" : "You";
    const verb = state.turn === AUTOMA_PLAYER ? "wins" : "win";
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

  if (state.turn === AUTOMA_PLAYER || automaThinking) {
    return "The Automa is thinking…";
  }

  if (state.currentPiece === null) {
    if (selectedPiece !== null) {
      return `Your turn. Selected ${pieceDescription(selectedPiece)}. Press the ↑Send button to give it to the Automa.`;
    }
    return "Your turn. Select an opening piece for the Automa, then press the ↑Send button.";
  }

  if (pendingPlacement === null) {
    return "Your turn. Place the piece the Automa handed you on an empty square.";
  }

  if (selectedPiece !== null) {
    return `Your turn. Piece placed at ${squareName(pendingPlacement)}; you can move it to another empty square. Press the ↑Send button to send ${pieceDescription(selectedPiece)} to the Automa.`;
  }

  return `Your turn. Piece placed at ${squareName(pendingPlacement)}; you can move it to another empty square. Select a piece, then press the ↑Send button to send it to the Automa.`;
}

export function AutomaGameScreen({
  viewMode,
  onViewModeChange,
  theme,
  showLabels,
  onBack,
}: AutomaGameScreenProps) {
  const [firstPlayer, setFirstPlayer] = useState<Player>(() =>
    choosePracticeFirstPlayer(),
  );
  const [state, setState] = useState<GameState>(() =>
    createInitialState(0, firstPlayer),
  );
  const [pendingPlacement, setPendingPlacement] = useState<number | null>(null);
  const [selectedPiece, setSelectedPiece] = useState<number | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [automaMessage, setAutomaMessage] = useState<string | null>(null);
  const [automaThinking, setAutomaThinking] = useState(false);
  const [difficulty, setDifficulty] = useState<AutomaDifficulty>(loadDifficulty);

  useEffect(() => {
    try {
      localStorage.setItem(DIFFICULTY_KEY, difficulty);
    } catch {
      // The chosen difficulty still applies for this visit.
    }
  }, [difficulty]);

  useEffect(() => {
    if (state.status !== "active" || state.turn !== AUTOMA_PLAYER) {
      setAutomaThinking(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    setAutomaThinking(true);

    function finish(move: Move) {
      if (cancelled) {
        return;
      }

      try {
        const placedPiece = state.currentPiece;
        const next = applyMove(state, move);

        setState(next);
        setHint(null);

        if (move.place !== null && placedPiece !== null) {
          const placement = `The Automa placed ${pieceDescription(placedPiece)} at ${squareName(move.place)}`;
          if (next.status === "won" && next.turn === AUTOMA_PLAYER) {
            setAutomaMessage(`${placement} and won.`);
          } else if (next.status === "draw") {
            setAutomaMessage(`${placement}; the board is full.`);
          } else if (next.currentPiece !== null) {
            setAutomaMessage(
              `${placement} and handed you ${pieceDescription(next.currentPiece)}.`,
            );
          } else {
            setAutomaMessage(`${placement}.`);
          }
        } else if (move.handoff !== null) {
          setAutomaMessage(
            `The Automa handed you ${pieceDescription(move.handoff)}.`,
          );
        }
      } catch (error) {
        setHint(error instanceof Error ? error.message : "The Automa could not move.");
      } finally {
        setAutomaThinking(false);
      }
    }

    function fail(error: unknown) {
      if (cancelled) {
        return;
      }
      setHint(error instanceof Error ? error.message : "The Automa could not move.");
      setAutomaThinking(false);
    }

    const timer = window.setTimeout(() => {
      if (usesCompleteSearch(state, difficulty)) {
        void choosePerfectMove(state, controller.signal).then(finish).catch(fail);
        return;
      }

      try {
        finish(chooseAutomaMove(state, difficulty));
      } catch (error) {
        fail(error);
      }
    }, 120);

    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [state, difficulty]);

  function resetGame() {
    const nextFirstPlayer = nextPracticeFirstPlayer(state, firstPlayer);
    setFirstPlayer(nextFirstPlayer);
    setState(createInitialState(0, nextFirstPlayer));
    setPendingPlacement(null);
    setSelectedPiece(null);
    setHint(null);
    setAutomaMessage(null);
    setAutomaThinking(false);
  }

  function commit(place: number | null, handoff: number | null) {
    try {
      const next = applyMove(state, { place, handoff });
      setState(next);
      setPendingPlacement(null);
      setSelectedPiece(null);
      setHint(null);
      setAutomaMessage(null);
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
          <span aria-hidden="true">←</span> Back
        </button>
        <button type="button" className="secondary" onClick={resetGame}>
          New game
        </button>
      </div>

      <div className="setting-row">
        <label htmlFor="automa-difficulty">Difficulty</label>
        <select
          id="automa-difficulty"
          value={difficulty}
          aria-describedby="automa-difficulty-hint"
          onChange={(event) =>
            setDifficulty(normalizeAutomaDifficulty(event.currentTarget.value))
          }
        >
          {AUTOMA_DIFFICULTIES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <p
        className={`hint${difficulty === "perfect" ? " automa-warning" : ""}`}
        id="automa-difficulty-hint"
      >
        {AUTOMA_DIFFICULTIES.find((option) => option.value === difficulty)?.description}
      </p>

      <p className="muted">
        {firstPlayer === HUMAN_PLAYER
          ? "You play first. Select an opening piece to hand to the Automa."
          : "The Automa plays first and hands you an opening piece."}{" "}
        The Automa moves automatically, and after a win the loser opens the next
        game.
      </p>

      <GameView
        title="Practice vs. Automa"
        state={state}
        viewMode={viewMode}
        onViewModeChange={onViewModeChange}
        theme={theme}
        showLabels={showLabels}
        statusText={automaStatus(state, pendingPlacement, selectedPiece, automaThinking)}
        statusError={hint}
        indicator={automaThinking ? "spinner" : "none"}
        pendingPlacement={pendingPlacement}
        selectedPiece={selectedPiece}
        myTurn={state.status === "active" && state.turn === HUMAN_PLAYER}
        onPlace={handlePlace}
        onSelect={handleSelect}
        onSubmit={handleSubmit}
        busy={automaThinking}
      />

      {automaMessage && state.status === "active" && !automaThinking && (
        <p className="muted" role="status" aria-live="polite">
          {automaMessage}
        </p>
      )}
    </>
  );
}
