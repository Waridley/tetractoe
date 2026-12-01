import { pieceAttributeValue } from "@tetractoe/rules";
import type { Attribute } from "@tetractoe/rules";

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
