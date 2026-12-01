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
  const pieceTooltipRef = useRef<HTMLDivElement | null>(null);
  const currentPieceRef = useRef<HTMLDivElement | null>(null);
  const [tooltipPosition, setTooltipPosition] = useState<TooltipPosition | null>(null);
  const [pieceTooltipPosition, setPieceTooltipPosition] = useState<TooltipPosition | null>(null);
  const lastAutoScrollRef = useRef<string | null>(null);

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
    lastAutoScrollRef.current = null;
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
  const placing = stage === "place" && state.status === "active";
  const actionTooltipText = placing
    ? "Tap to place it here"
    : stage === "handoff"
      ? selectedPiece === null
        ? "Select the circled piece to hand over."
        : "Press ↑Send to hand it over."
      : status;

  useLayoutEffect(() => {
    const section = tutorialRef.current;
    const tooltip = tooltipRef.current;
    const pieceTooltip = pieceTooltipRef.current;
    const currentPiece = currentPieceRef.current;
    if (!section) {
      setTooltipPosition(null);
      setPieceTooltipPosition(null);
      return;
    }

    let updateFrame = 0;
    let cameraFrame = 0;

    const samePosition = (a: TooltipPosition | null, b: TooltipPosition | null): boolean => {
      if (a === null || b === null) {
        return a === b;
      }
      return (
        Math.abs(a.top - b.top) < 0.5 &&
        Math.abs(a.left - b.left) < 0.5 &&
        a.placement === b.placement &&
        Math.abs(a.arrowLeft - b.arrowLeft) < 0.5
      );
    };

    const placeTooltip = (
      anchor: DOMRect,
      tip: DOMRect,
      preferred: TooltipPosition["placement"],
    ): TooltipPosition => {
      const gap = 14;
      const statusRect = section
        .querySelector<HTMLElement>(".status")
        ?.getBoundingClientRect();
      const aboveTop = anchor.top - tip.height - gap;
      const aboveOverlapsStatus =
        statusRect !== undefined &&
        aboveTop < statusRect.bottom + 6 &&
        aboveTop + tip.height > statusRect.top - 6;

      let placement = preferred;
      let top = placement === "above" ? aboveTop : anchor.bottom + gap;

      if (placement === "above" && (aboveTop < 8 || aboveOverlapsStatus)) {
        placement = "below";
        top = anchor.bottom + gap;
      } else if (placement === "below" && top + tip.height > window.innerHeight - 8) {
        placement = "above";
        top = anchor.top - tip.height - gap;
      }

      const anchorCenter = anchor.left + anchor.width / 2;
      const maxLeft = Math.max(8, window.innerWidth - tip.width - 8);
      const left = Math.min(Math.max(8, anchorCenter - tip.width / 2), maxLeft);
      const arrowLeft = Math.min(
        Math.max(18, anchorCenter - left),
        Math.max(18, tip.width - 18),
      );
      return { top, left, placement, arrowLeft };
    };

    const update = () => {
      const target = section.querySelector<HTMLElement>(".tutorial-target");
      if (tooltip && target) {
        const tipRect = tooltip.getBoundingClientRect();
        if (tipRect.width > 0 && tipRect.height > 0) {
          const next = placeTooltip(target.getBoundingClientRect(), tipRect, "above");
          setTooltipPosition((current) => (samePosition(current, next) ? current : next));
        }
      } else {
        setTooltipPosition((current) => (current === null ? current : null));
      }

      if (pieceTooltip && currentPiece) {
        const tipRect = pieceTooltip.getBoundingClientRect();
        if (tipRect.width > 0 && tipRect.height > 0) {
          const next = placeTooltip(currentPiece.getBoundingClientRect(), tipRect, "below");
          setPieceTooltipPosition((current) => (samePosition(current, next) ? current : next));
        }
      } else {
        setPieceTooltipPosition((current) => (current === null ? current : null));
      }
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
    if (tooltip) observer?.observe(tooltip);
    if (pieceTooltip) observer?.observe(pieceTooltip);
    if (currentPiece) observer?.observe(currentPiece);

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
  }, [
    game,
    hint,
    selectedPiece,
    stage,
    state.currentPiece,
    state.status,
    status,
    userMoveIndex,
    viewMode,
  ]);

  useLayoutEffect(() => {
    if (userMoveIndex >= 2 || state.status !== "active") {
      return;
    }

    const target = tutorialRef.current?.querySelector<HTMLElement>(".tutorial-target");
    if (!target) {
      return;
    }

    const key = `${userMoveIndex}:${stage}:${selectedPiece ?? "none"}`;
    if (lastAutoScrollRef.current === key) {
      return;
    }
    lastAutoScrollRef.current = key;

    const frame = requestAnimationFrame(() => {
      const rect = target.getBoundingClientRect();
      const margin = 12;
      const fullyVisible =
        rect.top >= margin &&
        rect.left >= margin &&
        rect.bottom <= window.innerHeight - margin &&
        rect.right <= window.innerWidth - margin;

      if (!fullyVisible) {
        const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        target.scrollIntoView({
          block: "center",
          inline: "nearest",
          behavior: reduceMotion ? "auto" : "smooth",
        });
      }
    });

    return () => cancelAnimationFrame(frame);
  }, [selectedPiece, stage, state.status, userMoveIndex]);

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
      <p className="sr-only tutorial-status" role="status" aria-live="polite">
        {status}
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
            <div className="current-piece" ref={currentPieceRef}>
              <PieceIcon piece={state.currentPiece} size="3rem" />
              <PieceAttributes piece={state.currentPiece} />
            </div>
          ) : state.status === "won" ? (
            <p className="notice tutorial-complete">{status}</p>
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
          key={actionTooltipText}
          className="tutorial-tooltip tutorial-tooltip-action"
          data-placement={tooltipPosition?.placement ?? "above"}
          style={
            {
              top: tooltipPosition?.top ?? 0,
              left: tooltipPosition?.left ?? 0,
              visibility: tooltipPosition ? "visible" : "hidden",
              "--tutorial-arrow-x": `${tooltipPosition?.arrowLeft ?? 0}px`,
            } as CSSProperties
          }
          aria-hidden="true"
        >
          {actionTooltipText}
        </div>
      )}

      {placing && (
        <div
          ref={pieceTooltipRef}
          className="tutorial-tooltip tutorial-tooltip-piece"
          data-placement={pieceTooltipPosition?.placement ?? "below"}
          style={
            {
              top: pieceTooltipPosition?.top ?? 0,
              left: pieceTooltipPosition?.left ?? 0,
              visibility: pieceTooltipPosition ? "visible" : "hidden",
              "--tutorial-arrow-x": `${pieceTooltipPosition?.arrowLeft ?? 0}px`,
            } as CSSProperties
          }
          aria-hidden="true"
        >
          The opponent handed you this piece.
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
