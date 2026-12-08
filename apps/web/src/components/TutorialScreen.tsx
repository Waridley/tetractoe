import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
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
import { generateTutorialGame, type TutorialGame } from "../tutorialGame";
import {
  SCROLL_ARROWS,
  scrollHintText,
  type ScrollDirection,
} from "../tutorialHints";
import { Board } from "./Board";
import { BoardViewToggle } from "./BoardViewToggle";
import { Tray } from "./Tray";
import { PieceIcon } from "./PieceIcon";
import { PieceAttributes } from "./PieceAttributes";
import { ScreenStatus } from "./ScreenStatus";
import type { Theme, ViewMode } from "../types";

interface TutorialScreenProps {
  viewMode: ViewMode;
  onViewModeChange: (viewMode: ViewMode) => void;
  theme: Theme;
  showLabels: boolean;
  onBack: () => void;
}

type Stage = "place" | "handoff" | "won";

interface TooltipPosition {
  top: number;
  left: number;
  placement: "above" | "below" | "left" | "right";
  arrowLeft: number;
  arrowTop: number;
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

export function TutorialScreen({
  viewMode,
  onViewModeChange,
  theme,
  showLabels,
  onBack,
}: TutorialScreenProps) {
  const [game, setGame] = useState<TutorialGame>(() => generateTutorialGame());
  const [state, setState] = useState<GameState>(() =>
    applyMove(createInitialState(), game.opening),
  );
  const [userMoveIndex, setUserMoveIndex] = useState(0);
  const [started, setStarted] = useState(false);
  const [starting, setStarting] = useState(false);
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
  const [scrollDirection, setScrollDirection] = useState<ScrollDirection | null>(null);
  const [finePointer, setFinePointer] = useState(() =>
    window.matchMedia("(hover: hover) and (pointer: fine)").matches,
  );
  const lastAutoScrollRef = useRef<string | null>(null);
  const startingRef = useRef(false);
  startingRef.current = starting;

  const expectedMove = game.playerMoves[userMoveIndex];
  const expectedHandoff = stage === "handoff" ? expectedMove?.handoff ?? null : null;
  const highlightIndex =
    started && stage === "place" && state.status === "active" ? expectedMove?.place ?? null : null;
  const highlightPiece =
    started && stage === "handoff" && selectedPiece === null ? expectedHandoff : null;
  const highlightSend = started && stage === "handoff" && selectedPiece !== null;
  const trayDisabled = !started || stage !== "handoff" || state.status !== "active";
  const sendDisabled = trayDisabled || selectedPiece === null;
  const highlightStart = !started && state.status === "active";

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse") {
        setFinePointer(true);
      } else if (event.pointerType === "touch" || event.pointerType === "pen") {
        setFinePointer(false);
      }
    };

    window.addEventListener("pointerdown", handlePointerDown, { passive: true });
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, []);

  function restart() {
    lastAutoScrollRef.current = null;
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    const nextGame = generateTutorialGame();
    setGame(nextGame);
    setState(applyMove(createInitialState(), nextGame.opening));
    setUserMoveIndex(0);
    setStarted(false);
    setStarting(false);
    setStage("place");
    setPendingPlacement(null);
    setSelectedPiece(null);
    setHint(null);
    setOpponentMessage(null);
    setScrollDirection(null);
  }

  function handleStart() {
    if (starting) {
      return;
    }

    const section = tutorialRef.current;
    const board3d = section?.querySelector<HTMLElement>(".board-3d");
    const hasSized3dCell =
      board3d !== null &&
      board3d !== undefined &&
      Array.from(board3d.querySelectorAll<HTMLElement>(".cell")).some((cell) => {
        const rect = cell.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
    const boardLoading = viewMode === "3d" && !hasSized3dCell;

    setStarting(boardLoading);
    setStarted(true);
  }

  function handlePlace(index: number) {    if (!started || stage !== "place" || state.status !== "active" || state.currentPiece === null) {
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
    if (!started || stage !== "handoff" || state.status !== "active") {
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
      !started ||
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
  const placing = started && stage === "place" && state.status === "active";
  const actionTooltipText = placing
    ? "Tap to place it here"
    : stage === "handoff"
      ? selectedPiece === null
        ? "Select the circled piece to hand over."
        : "Press ↑Send to hand it over."
      : status;

  useLayoutEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, []);

  useLayoutEffect(() => {
    const section = tutorialRef.current;
    const tooltip = tooltipRef.current;
    const pieceTooltip = pieceTooltipRef.current;
    const currentPiece = currentPieceRef.current;
    if (!section || !started) {
      setTooltipPosition(null);
      setPieceTooltipPosition(null);
      return;
    }

    let updateFrame = 0;
    let cameraFrame = 0;
    let fallbackFrame = 0;
    let fallbackTimer: number | undefined;

    const samePosition = (a: TooltipPosition | null, b: TooltipPosition | null): boolean => {
      if (a === null || b === null) {
        return a === b;
      }
      return (
        Math.abs(a.top - b.top) < 0.5 &&
        Math.abs(a.left - b.left) < 0.5 &&
        a.placement === b.placement &&
        Math.abs(a.arrowLeft - b.arrowLeft) < 0.5 &&
        Math.abs(a.arrowTop - b.arrowTop) < 0.5
      );
    };

    const visibleBounds = (element: HTMLElement, margin: number) => {
      let top = margin;
      let left = margin;
      let right = window.innerWidth - margin;
      let bottom = window.innerHeight - margin;

      const container = element.closest<HTMLElement>(".board-wrap, .tray");
      if (container) {
        const bounds = container.getBoundingClientRect();
        top = Math.max(top, bounds.top);
        left = Math.max(left, bounds.left);
        right = Math.min(right, bounds.right);
        bottom = Math.min(bottom, bounds.bottom);
      }

      return { top, left, right, bottom };
    };

    const isOnScreen = (element: HTMLElement, rect: DOMRect): boolean => {
      if (rect.width <= 0 || rect.height <= 0) {
        return false;
      }
      const bounds = visibleBounds(element, 0);
      return (
        rect.bottom > bounds.top &&
        rect.top < bounds.bottom &&
        rect.right > bounds.left &&
        rect.left < bounds.right
      );
    };

    const isFullyVisible = (element: HTMLElement, rect: DOMRect): boolean => {
      if (rect.width <= 0 || rect.height <= 0) {
        return false;
      }
      const bounds = visibleBounds(element, 12);
      return (
        rect.top >= bounds.top &&
        rect.left >= bounds.left &&
        rect.bottom <= bounds.bottom &&
        rect.right <= bounds.right
      );
    };

    const scrollDirectionFor = (
      element: HTMLElement,
      rect: DOMRect,
    ): ScrollDirection | null => {
      const bounds = visibleBounds(element, 0);
      const verticalCenter = rect.top + rect.height / 2;
      const middleTop = window.innerHeight / 3;
      const middleBottom = (window.innerHeight * 2) / 3;

      const allHorizontal: Array<{ direction: ScrollDirection; amount: number }> = [
        { direction: "left", amount: bounds.left - rect.left },
        { direction: "right", amount: rect.right - bounds.right },
      ];
      const horizontalCandidates = allHorizontal.filter(
        (candidate) => candidate.amount > 0,
      );
      horizontalCandidates.sort((a, b) => b.amount - a.amount);

      const allVertical: Array<{ direction: ScrollDirection; amount: number }> = [
        { direction: "up", amount: bounds.top - rect.top },
        { direction: "down", amount: rect.bottom - bounds.bottom },
      ];
      const verticalCandidates = allVertical.filter((candidate) => candidate.amount > 0);
      verticalCandidates.sort((a, b) => b.amount - a.amount);

      if (verticalCandidates.length === 0) {
        return horizontalCandidates[0]?.direction ?? null;
      }

      // Prefer vertical travel until the action is in the middle third of the
      // viewport. Only then switch to a horizontal hint if the board still
      // needs to scroll sideways.
      if (verticalCenter < middleTop) {
        return "up";
      }
      if (verticalCenter > middleBottom) {
        return "down";
      }
      if (horizontalCandidates.length > 0) {
        return horizontalCandidates[0].direction;
      }
      return verticalCandidates[0]?.direction ?? null;
    };

    const overlaps = (
      a: { top: number; left: number; width: number; height: number },
      b: { top: number; left: number; width: number; height: number },
    ): boolean =>
      a.left < b.left + b.width &&
      a.left + a.width > b.left &&
      a.top < b.top + b.height &&
      a.top + a.height > b.top;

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
      const belowTop = anchor.bottom + gap;
      const aboveOverlapsStatus =
        statusRect !== undefined &&
        aboveTop < statusRect.bottom + 6 &&
        aboveTop + tip.height > statusRect.top - 6;

      const maxTop = Math.max(8, window.innerHeight - tip.height - 8);
      const maxLeft = Math.max(8, window.innerWidth - tip.width - 8);
      const anchorCenterX = anchor.left + anchor.width / 2;
      const anchorCenterY = anchor.top + anchor.height / 2;
      const centeredTop = anchorCenterY - tip.height / 2;
      const centeredLeft = anchorCenterX - tip.width / 2;
      const rightLeft = anchor.right + gap;
      const leftLeft = anchor.left - tip.width - gap;

      let placement = preferred;
      let top = centeredTop;
      let left = centeredLeft;

      if (placement === "above") {
        top = aboveTop;
        if (aboveTop < 8 || aboveOverlapsStatus) {
          placement = "below";
          top = belowTop;
        }
      } else if (placement === "below") {
        top = belowTop;
        if (top + tip.height > window.innerHeight - 8) {
          placement = "above";
          top = aboveTop;
        }
      } else if (placement === "right") {
        left = rightLeft;
        if (left + tip.width > window.innerWidth - 8) {
          placement = "left";
          left = leftLeft;
        }
      } else {
        left = leftLeft;
        if (left < 8) {
          placement = "right";
          left = rightLeft;
        }
      }

      top = Math.min(Math.max(8, top), maxTop);
      left = Math.min(Math.max(8, left), maxLeft);

      const arrowLeft = Math.min(
        Math.max(18, anchorCenterX - left),
        Math.max(18, tip.width - 18),
      );
      const arrowTop = Math.min(
        Math.max(18, anchorCenterY - top),
        Math.max(18, tip.height - 18),
      );
      return { top, left, placement, arrowLeft, arrowTop };
    };

    const scrollKey = `${userMoveIndex}:${stage}:${selectedPiece ?? "none"}`;

    const scrollTargetHorizontallyIntoView = (element: HTMLElement) => {
      const container = element.closest<HTMLElement>(".board-wrap");
      if (!container) {
        return;
      }
      const containerRect = container.getBoundingClientRect();
      const elementRect = element.getBoundingClientRect();
      const margin = 12;
      if (elementRect.left < containerRect.left + margin) {
        container.scrollLeft -= containerRect.left + margin - elementRect.left;
      } else if (elementRect.right > containerRect.right - margin) {
        container.scrollLeft += elementRect.right - (containerRect.right - margin);
      }
    };

    const scrollBothIntoView = (piece: HTMLElement, target: HTMLElement) => {
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const behavior = reduceMotion ? "auto" : "smooth";
      scrollTargetHorizontallyIntoView(target);

      cancelAnimationFrame(fallbackFrame);
      if (fallbackTimer !== undefined) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = undefined;
      }

      const startFallback = () => {
        // Both cannot fit together. Show the current piece box first, then
        // return to the board so the player sees where it belongs. Start the
        // pause only after the piece box has actually reached its resting spot.
        piece.scrollIntoView({ block: "center", inline: "nearest", behavior });

        let lastTop = piece.getBoundingClientRect().top;
        let stableFrames = 0;
        const waitStarted = performance.now();
        const waitForPiece = () => {
          const rect = piece.getBoundingClientRect();
          const visible = isFullyVisible(piece, rect);
          const stable = Math.abs(rect.top - lastTop) < 0.5;
          lastTop = rect.top;
          stableFrames = visible && stable ? stableFrames + 1 : 0;
          const timedOut = performance.now() - waitStarted > 4000;

          if ((visible && stableFrames >= 3) || timedOut) {
            fallbackTimer = window.setTimeout(() => {
              target.scrollIntoView({ block: "center", inline: "nearest", behavior });
            }, 2000);
            return;
          }

          fallbackFrame = requestAnimationFrame(waitForPiece);
        };
        fallbackFrame = requestAnimationFrame(waitForPiece);
      };

      const margin = 16;
      let alignAttempts = 0;
      const align = (): "visible" | "adjusted" | "impossible" => {
        const pieceRect = piece.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        if (isFullyVisible(piece, pieceRect) && isFullyVisible(target, targetRect)) {
          return "visible";
        }

        const top = Math.min(pieceRect.top, targetRect.top);
        const bottom = Math.max(pieceRect.bottom, targetRect.bottom);
        const span = bottom - top;
        if (span + margin * 2 > window.innerHeight) {
          return "impossible";
        }

        const desiredTop = Math.max(margin, (window.innerHeight - span) / 2);
        window.scrollTo({
          top: window.scrollY + top - desiredTop,
          left: window.scrollX,
          behavior: "auto",
        });
        return "adjusted";
      };

      const settle = () => {
        const result = align();
        if (result === "visible") {
          return;
        }
        if (result === "impossible") {
          startFallback();
          return;
        }

        alignAttempts += 1;
        if (alignAttempts >= 3) {
          startFallback();
          return;
        }
        fallbackFrame = requestAnimationFrame(settle);
      };

      fallbackFrame = requestAnimationFrame(settle);
    };

    const update = () => {
      const target = section.querySelector<HTMLElement>(".tutorial-target");
      let targetRect: DOMRect | null = null;
      let actionBox: { top: number; left: number; width: number; height: number } | null = null;
      let actionTooltipVisible = false;

      if (target) {
        const rect = target.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          targetRect = rect;

          if (
            userMoveIndex < 2 &&
            state.status === "active" &&
            lastAutoScrollRef.current !== scrollKey
          ) {
            lastAutoScrollRef.current = scrollKey;
            if (stage === "place" && currentPiece) {
              scrollBothIntoView(currentPiece, target);
            } else if (!isFullyVisible(target, rect)) {
              const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
              target.scrollIntoView({
                block: "nearest",
                inline: "nearest",
                behavior: reduceMotion ? "auto" : "smooth",
              });
            }
          }

          if (startingRef.current) {
            startingRef.current = false;
            setStarting(false);
          }
        }
      }

      if (tooltip && target && targetRect && isOnScreen(target, targetRect)) {
        const tipRect = tooltip.getBoundingClientRect();
        if (tipRect.width > 0 && tipRect.height > 0) {
          const next = placeTooltip(targetRect, tipRect, "above");
          actionTooltipVisible = true;
          actionBox = {
            top: next.top,
            left: next.left,
            width: tipRect.width,
            height: tipRect.height,
          };
          setTooltipPosition((current) => (samePosition(current, next) ? current : next));
        }
      } else {
        setTooltipPosition((current) => (current === null ? current : null));
      }

      if (pieceTooltip && currentPiece) {
        const pieceRect = currentPiece.getBoundingClientRect();
        const tipRect = pieceTooltip.getBoundingClientRect();
        if (
          isOnScreen(currentPiece, pieceRect) &&
          tipRect.width > 0 &&
          tipRect.height > 0
        ) {
          const candidates: Array<TooltipPosition["placement"]> = [
            "above",
            "below",
            "right",
            "left",
          ];
          let chosen: TooltipPosition | null = null;
          let fallback: TooltipPosition | null = null;
          for (const preferred of candidates) {
            const candidate = placeTooltip(pieceRect, tipRect, preferred);
            fallback ??= candidate;
            const candidateBox = {
              top: candidate.top,
              left: candidate.left,
              width: tipRect.width,
              height: tipRect.height,
            };
            const hitsTarget = targetRect !== null && overlaps(candidateBox, targetRect);
            const hitsAction = actionBox !== null && overlaps(candidateBox, actionBox);
            if (!hitsTarget && !hitsAction) {
              chosen = candidate;
              break;
            }
          }
          chosen ??= fallback;
          setPieceTooltipPosition((current) => (samePosition(current, chosen) ? current : chosen));
        } else {
          setPieceTooltipPosition((current) => (current === null ? current : null));
        }
      } else {
        setPieceTooltipPosition((current) => (current === null ? current : null));
      }

      if (!started || userMoveIndex < 2 || state.status !== "active") {
        setScrollDirection((current) => (current === null ? current : null));
      } else if (!actionTooltipVisible) {
        const direction =
          target && targetRect ? scrollDirectionFor(target, targetRect) : null;
        setScrollDirection((current) => (current === direction ? current : direction));
      } else {
        setScrollDirection((current) => (current === null ? current : null));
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

    const layoutRoot = section.querySelector<HTMLElement>(".game-layout");
    const mutationObserver =
      typeof MutationObserver === "undefined" || !layoutRoot
        ? null
        : new MutationObserver(scheduleUpdate);
    if (layoutRoot && mutationObserver) {
      mutationObserver.observe(layoutRoot, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style"],
      });
    }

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
      cancelAnimationFrame(fallbackFrame);
      if (fallbackTimer !== undefined) {
        window.clearTimeout(fallbackTimer);
      }
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
      observer?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [
    game,
    hint,
    selectedPiece,
    stage,
    started,
    state.currentPiece,
    state.status,
    status,
    userMoveIndex,
    viewMode,
  ]);

  return (
    <section
      ref={tutorialRef}
      className="game tutorial-game"
      aria-labelledby="tutorial-heading"
    >
      <div className="toolbar">
        <button type="button" className="secondary" onClick={onBack}>
          <span aria-hidden="true">✓</span> Done
        </button>
        <button type="button" className="secondary" onClick={restart}>
          New tutorial game
        </button>
      </div>

      <h2 id="tutorial-heading">Scripted Tutorial</h2>
      <p className="muted">
        Follow the instructions. You are the second player, so the opponent opens by handing
        you a piece. Every move is pre-determined so you can focus on the controls.
      </p>
      {(!started || starting) && (
        <div className="toolbar">
          <button
            type="button"
            className={`tutorial-start-button${
              highlightStart ? " tutorial-target" : ""
            }`}
            disabled={starting}
            aria-busy={starting || undefined}
            aria-label={starting ? "Loading 3D board" : undefined}
            onClick={handleStart}
          >
            {starting ? <span className="throbber" aria-hidden="true" /> : "Start"}
          </button>
        </div>
      )}
      <ScreenStatus
        className="status"
        text={
          state.status === "won"
            ? "Game over. You won."
            : !started
              ? "Press Start to begin."
              : `Your turn · move ${userMoveIndex + 1} of ${game.playerMoves.length}.`
        }
        error={hint}
      />
      <p className="sr-only tutorial-status" role="status" aria-live="polite">
        {started ? status : "Press Start to begin the tutorial."}
      </p>

      <div className="game-layout">
        <div className="board-column">
          <div className="current-piece-section">
            <h3>
              {state.status === "won"
                ? "Tutorial Complete"
                : stage === "handoff"
                  ? "Placed Piece"
                  : "Current Piece to Place"}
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
          </div>

          <div className="board-wrap">
            <Board
              state={state}
              viewMode={viewMode}
              theme={theme}
              onPlace={handlePlace}
              disabled={!started || stage !== "place" || state.status !== "active"}
              pendingPlacement={pendingPlacement}
              showLabels={showLabels}
              highlightIndex={highlightIndex}
            />
          </div>

          <BoardViewToggle viewMode={viewMode} onChange={onViewModeChange} />
        </div>

        <div className="side-panel">
          <h3>{stage === "handoff" ? "Select a Piece to Hand Over" : "Piece Pool"}</h3>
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

      {started && state.status !== "won" && (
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
              "--tutorial-arrow-y": `${tooltipPosition?.arrowTop ?? 0}px`,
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
              "--tutorial-arrow-y": `${pieceTooltipPosition?.arrowTop ?? 0}px`,
            } as CSSProperties
          }
          aria-hidden="true"
        >
          The opponent handed you this piece.
        </div>
      )}

      {scrollDirection && (
        <div
          className={`tutorial-tooltip tutorial-tooltip-scroll tutorial-tooltip-scroll-${scrollDirection}`}
          aria-hidden="true"
        >
          <span className="tutorial-tooltip-scroll-text">
            <span aria-hidden="true">{SCROLL_ARROWS[scrollDirection]}</span>{" "}
            {scrollHintText(scrollDirection, viewMode, {
              placing,
              finePointer,
            })}
          </span>
        </div>
      )}
    </section>
  );
}
