import { pieceDescription } from "@tetralattice/rules";
import { PieceIcon } from "./PieceIcon";

interface TrayProps {
  remaining: number[];
  onChoose: (piece: number) => void;
  disabled: boolean;
  label: string;
}

export function Tray({ remaining, onChoose, disabled, label }: TrayProps) {
  if (remaining.length === 0) {
    return <p>No pieces remain.</p>;
  }

  return (
    <ul className="tray" aria-label={label}>
      {remaining.map((piece) => {
        const description = pieceDescription(piece);
        return (
          <li key={piece}>
            <button
              type="button"
              className="piece-button"
              aria-label={`Choose ${description}`}
              aria-disabled={disabled}
              onClick={() => {
                if (!disabled) {
                  onChoose(piece);
                }
              }}
            >
              <PieceIcon piece={piece} size="2rem" />
              <span className="piece-name">{description}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
