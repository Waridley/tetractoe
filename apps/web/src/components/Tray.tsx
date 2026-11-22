import { pieceDescription } from "@tetralattice/rules";
import { PieceIcon } from "./PieceIcon";

interface TrayProps {
  remaining: number[];
  selected: number | null;
  onChoose: (piece: number) => void;
  disabled: boolean;
  label: string;
}

export function Tray({ remaining, selected, onChoose, disabled, label }: TrayProps) {
  if (remaining.length === 0) {
    return <p>No pieces remain.</p>;
  }

  return (
    <ul className="tray" aria-label={label}>
      {remaining.map((piece) => {
        const description = pieceDescription(piece);
        const isSelected = selected === piece;
        return (
          <li key={piece} className="tray-item">
            <button
              type="button"
              className={`piece-button ${isSelected ? "selected" : ""}`}
              aria-label={isSelected ? `Hand over ${description}` : `Select ${description}`}
              aria-disabled={disabled}
              onClick={() => {
                if (!disabled) {
                  onChoose(piece);
                }
              }}
            >
              <PieceIcon piece={piece} size="2rem" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
