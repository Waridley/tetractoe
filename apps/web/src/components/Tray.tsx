import { PIECE_COUNT, pieceDescription } from "@tetralattice/rules";
import { PieceIcon } from "./PieceIcon";

interface TrayProps {
  remaining: number[];
  selected: number | null;
  onSelect: (piece: number) => void;
  disabled: boolean;
  label: string;
  highlightPiece?: number | null;
}

export function Tray({
  remaining,
  selected,
  onSelect,
  disabled,
  label,
  highlightPiece = null,
}: TrayProps) {
  const available = new Set(remaining);
  const pieces = Array.from({ length: PIECE_COUNT }, (_, piece) => piece);

  return (
    <ul className="tray" aria-label={label}>
      {pieces.map((piece) => {
        const description = pieceDescription(piece);
        const used = !available.has(piece);
        const isSelected = !used && selected === piece;
        const actionLabel = used ? `Used ${description}` : `Select ${description}`;

        return (
          <li key={piece} className="tray-item">
            <button
              type="button"
              className={`piece-button${isSelected ? " selected" : ""}${used ? " used" : ""}${
                !used && highlightPiece === piece ? " tutorial-target" : ""
              }`}
              aria-label={actionLabel}
              aria-disabled={disabled || used}
              disabled={used}
              onClick={() => {
                if (!disabled && !used) {
                  onSelect(piece);
                }
              }}
            >
              <PieceIcon piece={piece} size="2.8rem" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
