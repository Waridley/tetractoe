import { describeBoard, pieceDescription } from "@tetralattice/rules";
import type { GameState } from "@tetralattice/rules";
import { Board } from "./Board";
import { Tray } from "./Tray";
import { PieceIcon } from "./PieceIcon";

interface GameViewProps {
  title: string;
  state: GameState;
  viewMode: "2d" | "3d";
  showLabels: boolean;
  statusText: string;
  pendingPlacement: number | null;
  myTurn: boolean;
  onPlace: (index: number) => void;
  onChoose: (piece: number) => void;
  busy: boolean;
}

export function GameView({
  title,
  state,
  viewMode,
  showLabels,
  statusText,
  pendingPlacement,
  myTurn,
  onPlace,
  onChoose,
  busy,
}: GameViewProps) {
  const active = state.status === "active";
  const trayDisabled =
    busy || !active || !myTurn || (state.currentPiece !== null && pendingPlacement === null);

  return (
    <section className="game" aria-labelledby="game-heading">
      <h2 id="game-heading">{title}</h2>
      <p className="status" role="status" aria-live="polite">
        {statusText}
      </p>

      <div className="game-layout">
        <div className="board-wrap">
          <Board
            state={state}
            viewMode={viewMode}
            onPlace={onPlace}
            disabled={busy || !active || state.currentPiece === null || !myTurn}
            pendingPlacement={pendingPlacement}
            showLabels={showLabels}
          />
        </div>

        <div className="side-panel">
          <h3>{!active ? "Game over" : myTurn ? "Current piece to place" : "Piece handed to the opponent"}</h3>
          {state.currentPiece !== null ? (
            <div className="current-piece">
              <PieceIcon piece={state.currentPiece} size="3rem" />
              <span>{pieceDescription(state.currentPiece)}</span>
            </div>
          ) : (
            <p>{active ? "No piece is on the table yet." : "The game is over."}</p>
          )}

          <h3>
            {!active
              ? "Pieces remaining"
              : !myTurn
                ? "Available pieces"
                : state.currentPiece === null
                  ? "Choose an opening piece"
                  : "Choose a piece to hand over"}
          </h3>
          <Tray
            remaining={state.remaining}
            onChoose={onChoose}
            disabled={trayDisabled}
            label="Pieces available to hand to the opponent"
          />

          {myTurn && state.currentPiece !== null && pendingPlacement === null && active && (
            <p className="hint">Place the current piece on an empty square first.</p>
          )}
          {myTurn && pendingPlacement !== null && active && (
            <p className="hint">Placement selected. Now choose the piece to hand over.</p>
          )}
        </div>
      </div>

      <details className="board-description">
        <summary>Describe board as text</summary>
        <pre>{describeBoard(state)}</pre>
      </details>
    </section>
  );
}
