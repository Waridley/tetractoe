import { pieceDescription, squareName } from "@tetractoe/rules";
import type { GameState } from "@tetractoe/rules";
import { Board } from "./Board";
import { BoardViewToggle } from "./BoardViewToggle";
import { Tray } from "./Tray";
import { PieceIcon } from "./PieceIcon";
import { PieceAttributes } from "./PieceAttributes";
import type { StatusIndicatorState } from "./StatusIndicator";
import { ScreenStatus } from "./ScreenStatus";
import { InlineFeedback } from "./InlineFeedback";
import { NudgeIcon } from "./ActionIcons";
import type { Theme, ViewMode } from "../types";

interface GameViewProps {
  title: string;
  lastActionAt?: string | null;
  lastActionLabel?: string | null;
  state: GameState;
  viewMode: ViewMode;
  onViewModeChange: (viewMode: ViewMode) => void;
  theme: Theme;
  showLabels: boolean;
  statusText: string;
  statusError?: string | null;
  pendingLabel?: string | null;
  indicator?: StatusIndicatorState;
  pendingPlacement: number | null;
  selectedPiece: number | null;
  myTurn: boolean;
  onPlace: (index: number) => void;
  onSelect: (piece: number) => void;
  onSubmit: () => void;
  busy: boolean;
  archived?: boolean;
  nudgeAvailable?: boolean;
  nudgeBusy?: boolean;
  nudgeMessage?: string | null;
  nudgeError?: string | null;
  nudgeLabel?: string;
  nudgeHint?: string;
  onNudge?: () => void;
}

export function GameView({
  title,
  lastActionAt = null,
  lastActionLabel = null,
  state,
  viewMode,
  onViewModeChange,
  theme,
  showLabels,
  statusText,
  statusError = null,
  pendingLabel = null,
  indicator = "none",
  pendingPlacement,
  selectedPiece,
  myTurn,
  onPlace,
  onSelect,
  onSubmit,
  busy,
  archived = false,
  nudgeAvailable = false,
  nudgeBusy = false,
  nudgeMessage = null,
  nudgeError = null,
  nudgeLabel = "Nudge opponent",
  nudgeHint = "It's been a while since your opponent moved.",
  onNudge,
}: GameViewProps) {
  const active = state.status === "active" && !archived;
  const trayDisabled =
    busy || !active || !myTurn || (state.currentPiece !== null && pendingPlacement === null);
  const submitDisabled =
    busy ||
    !active ||
    !myTurn ||
    selectedPiece === null ||
    (state.currentPiece !== null && pendingPlacement === null);

  return (
    <section className="game" aria-labelledby="game-heading">
      <h2 id="game-heading">{title}</h2>
      {lastActionAt && lastActionLabel && (
        <p className="game-last-action">
          {lastActionLabel} {new Date(lastActionAt).toLocaleString()}
        </p>
      )}
      <ScreenStatus
        className="status"
        indicator={indicator}
        text={statusText}
        pendingLabel={pendingLabel}
        error={statusError}
      />

      {(nudgeAvailable || nudgeMessage || nudgeError) && (
        <div className="nudge-panel">
          {nudgeAvailable && <p className="hint">{nudgeHint}</p>}
          {nudgeAvailable && onNudge && (
            <button
              type="button"
              className="secondary button-with-icon"
              disabled={nudgeBusy || busy}
              onClick={onNudge}
            >
              <NudgeIcon className="button-icon" />
              <span>{nudgeBusy ? "Sending nudge…" : nudgeLabel}</span>
            </button>
          )}
          <InlineFeedback
            className="inline-feedback"
            error={nudgeError}
            message={nudgeMessage}
          />
        </div>
      )}

      <div className="game-layout">
        <div className="board-column">
          <div className="current-piece-section">
            <h3>
              {archived
                ? "Archived Game"
                : !active
                  ? "Game Over"
                  : pendingPlacement !== null
                    ? `Placed Piece at ${squareName(pendingPlacement)}`
                    : myTurn
                      ? "Current Piece to Place"
                      : "Piece Handed to the Opponent"}
            </h3>
            {state.currentPiece !== null ? (
              <div className="current-piece">
                <PieceIcon piece={state.currentPiece} size="3rem" />
                <PieceAttributes piece={state.currentPiece} />
              </div>
            ) : (
              <p>
                {archived
                  ? "This game was archived because a newer game exists with this player."
                  : active
                    ? "No piece is on the table yet."
                    : "The game is over."}
              </p>
            )}
          </div>

          <div className="board-wrap">
            <Board
              state={state}
              viewMode={viewMode}
              theme={theme}
              onPlace={onPlace}
              disabled={busy || !active || state.currentPiece === null || !myTurn}
              pendingPlacement={pendingPlacement}
              showLabels={showLabels}
            />
          </div>

          <BoardViewToggle viewMode={viewMode} onChange={onViewModeChange} />
        </div>

        <div className="side-panel">
          <h3>
            {!active
              ? "Piece Pool"
              : !myTurn
                ? "Piece Pool"
                : state.currentPiece === null
                  ? "Select an Opening Piece"
                  : "Select a Piece to Hand Over"}
          </h3>
          <div className="handoff-row">
            <button
              type="button"
              className="handoff-button"
              disabled={submitDisabled}
              aria-label={
                selectedPiece !== null
                  ? `↑Send: ${pieceDescription(selectedPiece)}`
                  : "↑Send: selected piece"
              }
              onClick={onSubmit}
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
            onSelect={onSelect}
            disabled={trayDisabled}
            label="Piece pool; used pieces are disabled"
          />

          {myTurn && state.currentPiece !== null && pendingPlacement === null && active && (
            <p className="hint">Place the current piece on an empty square first.</p>
          )}
          {myTurn && pendingPlacement !== null && selectedPiece === null && active && (
            <p className="hint">
              You can move the placed piece to another empty square. Select a piece, then press
              the ↑Send button.
            </p>
          )}
          {myTurn && pendingPlacement !== null && selectedPiece !== null && active && (
            <p className="hint">
              You can still move the placed piece. Press the ↑Send button when the placement is final.
            </p>
          )}
          {myTurn && state.currentPiece === null && selectedPiece !== null && active && (
            <p className="hint">Press the ↑Send button to give the selected piece to the opponent.</p>
          )}
        </div>
      </div>
    </section>
  );
}
