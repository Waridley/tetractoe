import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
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
import { StatusIndicator } from "./StatusIndicator";
import type { Theme, ViewMode } from "../types";

interface TutorialScreenProps {
  viewMode: ViewMode;
  theme: Theme;
  showLabels: boolean;
  onBack: () => void;
}

type Stage = "place" | "handoff" | "won";

interface TooltipPosition {
  top: number;
  left: number;
  placement: "above" | "below";
  arrowLeft: number;
}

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
  const tutorialRef = useRef<HTMLElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const [tooltipPosition, setTooltipPosition] = useState<TooltipPosition | null>(null);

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

  useLayoutEffect(() => {
    const section = tutorialRef.current;
    const tooltip = tooltipRef.current;
    if (!section || !tooltip) {
      setTooltipPosition(null);
      return;
    }

    let updateFrame = 0;
    let cameraFrame = 0;

    const update = () => {
      const target = section.querySelector<HTMLElement>(".tutorial-target");
      if (!target) {
        setTooltipPosition((current) => (current === null ? current : null));
        return;
      }

      const targetRect = target.getBoundingClientRect();
      const tooltipRect = tooltip.getBoundingClientRect();
      if (tooltipRect.width === 0 || tooltipRect.height === 0) {
        return;
      }

      const gap = 14;
      let placement: TooltipPosition["placement"] = "above";
      let top = targetRect.top - tooltipRect.height - gap;
      if (top < 8) {
        placement = "below";
        top = targetRect.bottom + gap;
      }

      const targetCenter = targetRect.left + targetRect.width / 2;
      const maxLeft = Math.max(8, window.innerWidth - tooltipRect.width - 8);
      const left = Math.min(Math.max(8, targetCenter - tooltipRect.width / 2), maxLeft);
      const arrowLeft = Math.min(
        Math.max(18, targetCenter - left),
        Math.max(18, tooltipRect.width - 18),
      );

      const next: TooltipPosition = { top, left, placement, arrowLeft };
      setTooltipPosition((current) =>
        current &&
        Math.abs(current.top - next.top) < 0.5 &&
        Math.abs(current.left - next.left) < 0.5 &&
        current.placement === next.placement &&
        Math.abs(current.arrowLeft - next.arrowLeft) < 0.5
          ? current
          : next,
      );
    };

    const scheduleUpdate = () => {
      cancelAnimationFrame(updateFrame);
      updateFrame = requestAnimationFrame(update);
    };

    scheduleUpdate();

    const handleViewportChange = () => scheduleUpdate();
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);

    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleUpdate);
    observer?.observe(section);
    observer?.observe(tooltip);

    if (viewMode === "3d") {
      const trackCamera = () => {
        update();
        cameraFrame = requestAnimationFrame(trackCamera);
      };
      cameraFrame = requestAnimationFrame(trackCamera);
    }

    return () => {
      cancelAnimationFrame(updateFrame);
      cancelAnimationFrame(cameraFrame);
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
      observer?.disconnect();
    };
  }, [game, hint, selectedPiece, stage, state.status, status, userMoveIndex, viewMode]);

  return (
    <section
      ref={tutorialRef}
      className="game tutorial-game"
      aria-labelledby="tutorial-heading"
    >
      <h2 id="tutorial-heading">Scripted tutorial</h2>
      <p className="muted">
        Follow the instructions. You are the second player, so the opponent opens by handing
        you a piece. This tutorial ends with a winning line.
      </p>
      <p className="status status-text" role="status" aria-live="polite">
        <StatusIndicator state="none" />
        <span className="status-copy">
          {state.status === "won"
            ? "Game over. You won."
            : `Your turn · move ${userMoveIndex + 1} of ${game.playerMoves.length}.`}
        </span>
      </p>

      {hint && (
        <p className="alert" role="alert">
          {hint}
        </p>
      )}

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
          ) : state.status === "won" ? (
            <p className="notice tutorial-complete tutorial-status" role="status" aria-live="polite">
              {status}
            </p>
          ) : (
            <p>No piece on the table yet.</p>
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
        </div>
      </div>

      {state.status !== "won" && (
        <div
          ref={tooltipRef}
          key={status}
          className="tutorial-tooltip tutorial-status"
          data-placement={tooltipPosition?.placement ?? "above"}
          style={
            {
              top: tooltipPosition?.top ?? 0,
              left: tooltipPosition?.left ?? 0,
              visibility: tooltipPosition ? "visible" : "hidden",
              "--tutorial-arrow-x": `${tooltipPosition?.arrowLeft ?? 0}px`,
            } as CSSProperties
          }
          role="status"
          aria-live="polite"
        >
          {status}
        </div>
      )}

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
