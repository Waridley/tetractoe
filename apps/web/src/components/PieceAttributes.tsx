import { ATTRIBUTE_VALUES, pieceAttribute } from "@tetralattice/rules";
import type { Attribute } from "@tetralattice/rules";

const ATTRIBUTE_ORDER: Attribute[] = ["color", "size", "shape", "fill"];

function attributeValue(piece: number, attribute: Attribute): string {
  return ATTRIBUTE_VALUES[attribute][pieceAttribute(piece, attribute) ? 1 : 0];
}

export function PieceAttributes({ piece }: { piece: number }) {
  return (
    <span className="piece-attributes">
      {ATTRIBUTE_ORDER.map((attribute) => (
        <span className="piece-attribute" key={attribute}>
          {attributeValue(piece, attribute)}
          {" "}
        </span>
      ))}
    </span>
  );
}
