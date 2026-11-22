import { pieceAttribute } from "@tetralattice/rules";

export function PieceIcon({ piece, size = "2.5rem" }: { piece: number; size?: string }) {
  const dark = pieceAttribute(piece, "color");
  const big = pieceAttribute(piece, "size");
  const square = pieceAttribute(piece, "shape");
  const hollow = !pieceAttribute(piece, "fill");

  const fill = dark ? "var(--piece-dark)" : "var(--piece-light)";
  const outline = dark ? "var(--piece-dark-outline)" : "var(--piece-light-outline)";
  const shadow = "var(--piece-shadow)";
  const strokeWidth = big ? 5 : 3;

  const shapeSize = big ? 72 : 52;
  const shapeStart = (100 - shapeSize) / 2;
  const radius = big ? 38 : 26;
  const holeRadius = big ? 14 : 10;
  const shadowY = square ? shapeStart + shapeSize + 5 : 50 + radius + 5;

  return (
    <svg
      className="piece-icon"
      viewBox="0 0 100 100"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <ellipse cx="50" cy={shadowY} rx="24" ry="6" fill={shadow} opacity="0.7" />
      {square ? (
        <>
          <rect
            x={shapeStart}
            y={shapeStart}
            width={shapeSize}
            height={shapeSize}
            rx={shapeSize * 0.1}
            fill={fill}
            stroke={outline}
            strokeWidth={strokeWidth}
          />
          {hollow && (
            <circle
              cx="50"
              cy="50"
              r={holeRadius}
              fill="none"
              stroke={outline}
              strokeWidth={big ? 4 : 3}
            />
          )}
        </>
      ) : (
        <>
          <circle
            cx="50"
            cy="50"
            r={radius}
            fill={fill}
            stroke={outline}
            strokeWidth={strokeWidth}
          />
          {hollow && (
            <circle
              cx="50"
              cy="50"
              r={holeRadius}
              fill="none"
              stroke={outline}
              strokeWidth={big ? 4 : 3}
            />
          )}
        </>
      )}
    </svg>
  );
}
