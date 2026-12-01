import { useState } from "react";
import {
  applyMove,
  createInitialState,
  describeBoard,
  findWinningLine,
  pieceDescription,
  squareName,
  winningAttributeValue,
  winningLineLocation,
  type GameState,
} from "@tetralattice/rules";
import { generateTutorialGame, type TutorialGame } from "../tutorialGame";
import { Board } from "./Board";
import { Tray } from "./Tray";
import { PieceIcon } from "./PieceIcon";
import { PieceAttributes } from "./PieceAttributes";
import type { Theme, ViewMode } from "../types";

interface TutorialScreenProps {
  viewMode: ViewMode;
  theme: Theme;
  showLabels: boolean;
  onBack: () => void;
}

type Stage = "place" | "handoff" | "won";

function tutorialStatus(
  game: TutorialGame,
  state: GameState,
  stage: Stage,
  userMoveIndex: number,
  pendingPlacement: number | null,
  opponentMessage: string | null,
): string {
  if (state.status === "won") {
    const location = winningLineLocation(state.winnerLine) ?? "on the board";
    return `Tutorial complete. You win with a shared ${state.winnerAttribute} line (${winningAttributeValue(state)}) ${location}.`;
  }

  const expected = game.playerMoves[userMoveIndex];
  if (!expected) {
    return "";
  }

  if (stage === "handoff") {
    if (expected.handoff === null || state.currentPiece === null || pendingPlacement === null) {
      return "";
    }
    return `Placed ${pieceDescription(state.currentPiece)} at ${squareName(pendingPlacement)}. Select ${pieceDescription(expected.handoff)} and press the ↑Send button to hand it to the opponent.`;
  }

  const current = state.currentPiece;
  const instruction =
    current !== null ? `Place ${pieceDescription(current)} at ${squareName(expected.place)}.` : "";

  if (opponentMessage) {
    return `${opponentMessage} ${instruction}`;
  }

  return current !== null
    ? `Opponent opened by handing you ${pieceDescription(current)}. ${instruction}`
    : instruction;
}

export function TutorialScreen({ viewMode, theme, showLabels, onBack }: TutorialScreenProps) {
  const [game, setGame] = useState<TutorialGame>(() => generateTutorialGame());
  const [state, setState] = useState<GameState>(() =>
    applyMove(createInitialState(), game.opening),
  );
  const [userMoveIndex, setUserMoveIndex] = useState(0);
  const [stage, setStage] = useState<Stage>("place");
  const [pendingPlacement, setPendingPlacement] = useState<number | null>(null);
  const [selectedPiece, setSelectedPiece] = useState<number | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [opponentMessage, setOpponentMessage] = useState<string | null>(null);

  const expectedMove = game.playerMoves[userMoveIndex];
  const expectedHandoff = stage === "handoff" ? expectedMove?.handoff ?? null : null;
  const highlightIndex =
    stage === "place" && state.status === "active" ? expectedMove?.place ?? null : null;
  const highlightPiece =
    stage === "handoff" && selectedPiece === null ? expectedHandoff : null;
  const highlightSend = stage === "handoff" && selectedPiece !== null;
  const trayDisabled = stage !== "handoff" || state.status !== "active";
  const sendDisabled = trayDisabled || selectedPiece === null;

  function restart() {
    const nextGame = generateTutorialGame();
    setGame(nextGame);
    setState(applyMove(createInitialState(), nextGame.opening));
    setUserMoveIndex(0);
    setStage("place");
    setPendingPlacement(null);
    setSelectedPiece(null);
    setHint(null);
    setOpponentMessage(null);
  }

  function handlePlace(index: number) {
    if (stage !== "place" || state.status !== "active" || state.currentPiece === null) {
      return;
    }

    if (!expectedMove || index !== expectedMove.place) {
      setHint(
        expectedMove
          ? `This tutorial places the piece at ${squareName(expectedMove.place)}.`
          : "This tutorial has no placement for this turn.",
      );
      return;
    }

    const afterPlacement = [...state.board];
    afterPlacement[index] = state.currentPiece;
    const winner = findWinningLine(afterPlacement);

    if (winner) {
      const next = applyMove(state, { place: index, handoff: null });
      setState(next);
      setStage("won");
      setPendingPlacement(null);
      setSelectedPiece(null);
      setHint(null);
      return;
    }

    setPendingPlacement(index);
    setStage("handoff");
    setSelectedPiece(null);
    setHint(null);
  }

  function handleSelect(piece: number) {
    if (stage !== "handoff" || state.status !== "active") {
      return;
    }

    if (!expectedMove || expectedMove.handoff === null) {
      return;
    }

    if (piece !== expectedMove.handoff) {
      setHint(`Select ${pieceDescription(expectedMove.handoff)} to hand to the opponent.`);
      return;
    }

    setSelectedPiece(piece);
    setHint(null);
  }

  function handleSubmit() {
    if (
      stage !== "handoff" ||
      state.status !== "active" ||
      pendingPlacement === null ||
      selectedPiece === null ||
      !expectedMove ||
      expectedMove.handoff === null
    ) {
      return;
    }

    if (selectedPiece !== expectedMove.handoff) {
      setHint(`Select ${pieceDescription(expectedMove.handoff)} to hand to the opponent.`);
      return;
    }

    try {
      const afterUser = applyMove(state, {
        place: pendingPlacement,
        handoff: selectedPiece,
      });
      const placedPiece = afterUser.currentPiece;
      const opponentMove = game.opponentMoves[userMoveIndex];

      if (!opponentMove) {
        setState(afterUser);
        setStage("won");
        return;
      }

      const opponentHandoff = opponentMove.handoff;
      if (opponentHandoff === null) {
        throw new Error("Tutorial opponent move is missing a handoff.");
      }

      const afterOpponent = applyMove(afterUser, {
        place: opponentMove.place,
        handoff: opponentHandoff,
      });

      setState(afterOpponent);
      setUserMoveIndex((current) => current + 1);
      setStage("place");
      setPendingPlacement(null);
      setSelectedPiece(null);
      setHint(null);
      setOpponentMessage(
        placedPiece !== null
          ? `Opponent placed ${pieceDescription(placedPiece)} at ${squareName(opponentMove.place)} and handed you ${pieceDescription(opponentHandoff)}.`
          : `Opponent handed you ${pieceDescription(opponentHandoff)}.`,
      );
    } catch (error) {
      setHint(error instanceof Error ? error.message : "That move is not legal.");
    }
  }

  const status = tutorialStatus(
    game,
    state,
    stage,
    userMoveIndex,
    pendingPlacement,
    opponentMessage,
  );

  return (
    <section className="game tutorial-game" aria-labelledby="tutorial-heading">
      <h2 id="tutorial-heading">Scripted tutorial</h2>
      <p className="muted">
        Follow the instructions. You are the second player, so the opponent opens by handing
        you a piece. This tutorial ends with a winning line.
      </p>
      <p className="muted">
        {state.status === "won"
          ? "Tutorial complete."
          : `Your move ${userMoveIndex + 1} of ${game.playerMoves.length}.`}
      </p>

      {hint && (
        <p className="alert" role="alert">
          {hint}
        </p>
      )}

      <p className="status status-text tutorial-status" role="status" aria-live="polite">
        <span className="status-copy">{status}</span>
      </p>

      <div className="game-layout">
        <div className="board-wrap">
          <Board
            state={state}
            viewMode={viewMode}
            theme={theme}
            onPlace={handlePlace}
            disabled={stage !== "place" || state.status !== "active"}
            pendingPlacement={pendingPlacement}
            showLabels={showLabels}
            highlightIndex={highlightIndex}
          />
        </div>

        <div className="side-panel">
          <h3>
            {state.status === "won"
              ? "Tutorial complete"
              : stage === "handoff"
                ? "Placed piece"
                : "Current piece to place"}
          </h3>
          {state.currentPiece !== null ? (
            <div className="current-piece">
              <PieceIcon piece={state.currentPiece} size="3rem" />
              <PieceAttributes piece={state.currentPiece} />
            </div>
          ) : (
            <p>{state.status === "won" ? "You completed the winning line." : "No piece on the table yet."}</p>
          )}

          <h3>{stage === "handoff" ? "Select a piece to hand over" : "Piece pool"}</h3>
          <div className="handoff-row">
            <button
              type="button"
              className={`handoff-button${highlightSend ? " tutorial-target" : ""}`}
              disabled={sendDisabled}
              aria-label={
                selectedPiece !== null
                  ? `↑Send: ${pieceDescription(selectedPiece)}`
                  : "↑Send: selected piece"
              }
              onClick={handleSubmit}
            >
              ↑Send:
            </button>
            {selectedPiece !== null && (
              <div className="piece-tooltip" role="status" aria-live="polite">
                <PieceAttributes piece={selectedPiece} />
              </div>
            )}
          </div>

          <Tray
            remaining={state.remaining}
            selected={selectedPiece}
            onSelect={handleSelect}
            disabled={trayDisabled}
            highlightPiece={highlightPiece}
            label={
              expectedHandoff !== null
                ? `Piece pool; select ${pieceDescription(expectedHandoff)} to hand over`
                : "Piece pool"
            }
          />

          {stage === "handoff" && pendingPlacement !== null && expectedHandoff !== null && (
            <p className="hint">
              Select {pieceDescription(expectedHandoff)} in the pool, then press ↑Send.
            </p>
          )}
          {stage === "place" && state.status === "active" && (
            <p className="hint">Place the piece on the square named in the instructions.</p>
          )}
        </div>
      </div>

      <div className="toolbar tutorial-actions">
        <button type="button" className="secondary" onClick={onBack}>
          Back
        </button>
        <button type="button" className="secondary" onClick={restart}>
          New tutorial game
        </button>
      </div>

      <details className="board-description">
        <summary>Describe board as text</summary>
        <pre>{describeBoard(state)}</pre>
      </details>
    </section>
  );
}
