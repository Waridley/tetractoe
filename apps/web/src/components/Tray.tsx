import { PIECE_COUNT, pieceDescription } from "@tetralattice/rules";
import { PieceIcon } from "./PieceIcon";

interface TrayProps {
  remaining: number[];
  selected: number | null;
  onChoose: (piece: number) => void;
  disabled: boolean;
  label: string;
}

export function Tray({ remaining, selected, onChoose, disabled, label }: TrayProps) {
  const available = new Set(remaining);
  const pieces = Array.from({ length: PIECE_COUNT }, (_, piece) => piece);

  return (
    <ul className="tray" aria-label={label}>
      {pieces.map((piece) => {
        const description = pieceDescription(piece);
        const used = !available.has(piece);
        const isSelected = !used && selected === piece;
        const actionLabel = used
          ? `Used ${description}`
          : isSelected
            ? `Hand over ${description}`
            : `Select ${description}`;

        return (
          <li key={piece} className="tray-item">
            <button
              type="button"
              className={`piece-button${isSelected ? " selected" : ""}${used ? " used" : ""}`}
              aria-label={actionLabel}
              aria-disabled={disabled || used}
              disabled={used}
              onClick={() => {
                if (!disabled && !used) {
                  onChoose(piece);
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
