import { pieceAttributeValue } from "@tetralattice/rules";
import type { Attribute } from "@tetralattice/rules";

const ATTRIBUTE_ORDER: Attribute[] = ["color", "size", "shape", "fill"];

export function PieceAttributes({ piece }: { piece: number }) {
  return (
    <span className="piece-attributes">
      {ATTRIBUTE_ORDER.map((attribute) => (
        <span className="piece-attribute" key={attribute}>
          {pieceAttributeValue(piece, attribute)}
          {" "}
        </span>
      ))}
    </span>
  );
}
