import { useRef } from "react";
import type { GameState } from "@tetralattice/rules";
import { pieceDescription, squareName } from "@tetralattice/rules";
import { PieceIcon } from "./PieceIcon";
import { PieceAttributes } from "./PieceAttributes";

interface BoardProps {
  state: GameState;
  viewMode: "top-down" | "isometric";
  onPlace: (index: number) => void;
  disabled: boolean;
  pendingPlacement: number | null;
  showLabels: boolean;
}

export function Board({ state, viewMode, onPlace, disabled, pendingPlacement, showLabels }: BoardProps) {
  const cellRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const row = Math.floor(index / 4);
    const column = index % 4;
    let nextRow = row;
    let nextColumn = column;

    if (event.key === "ArrowLeft") {
      nextColumn = Math.max(0, column - 1);
    } else if (event.key === "ArrowRight") {
      nextColumn = Math.min(3, column + 1);
    } else if (event.key === "ArrowUp") {
      nextRow = Math.max(0, row - 1);
    } else if (event.key === "ArrowDown") {
      nextRow = Math.min(3, row + 1);
    } else {
      return;
    }

    event.preventDefault();
    cellRefs.current[nextRow * 4 + nextColumn]?.focus();
  }

  return (
    <div
      className={`board ${viewMode === "isometric" ? "board-isometric" : ""}`}
      role="grid"
      aria-label="Game board, four rows by four columns"
    >
      {[0, 1, 2, 3].map((row) => (
        <div role="row" key={row} className="board-row">
          {[0, 1, 2, 3].map((column) => {
            const index = row * 4 + column;
            const piece = state.board[index];
            const displayedPiece = piece ?? (pendingPlacement === index ? state.currentPiece : null);
            const occupied = piece !== null;
            const canPlace = !occupied && state.currentPiece !== null && !disabled;
            const label = `${squareName(index)}, ${displayedPiece !== null ? pieceDescription(displayedPiece) : "empty"}`;

            return (
              <div role="gridcell" key={index} className="board-cell">
                <button
                  ref={(element) => {
                    cellRefs.current[index] = element;
                  }}
                  type="button"
                  className={`cell ${pendingPlacement === index ? "pending" : ""}`}
                  aria-label={label}
                  aria-disabled={!canPlace}
                  data-index={index}
                  onClick={() => {
                    if (canPlace) {
                      onPlace(index);
                    }
                  }}
                  onKeyDown={(event) => handleKeyDown(event, index)}
                >
                  {displayedPiece !== null && (
                    <PieceIcon
                      piece={displayedPiece}
                      size="2.8rem"
                      extruded={viewMode === "isometric"}
                    />
                  )}
                  {showLabels && displayedPiece !== null && (
                    <span className="piece-labels" aria-hidden="true">
                      <PieceAttributes piece={displayedPiece} />
                    </span>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
