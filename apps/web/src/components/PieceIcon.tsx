import { pieceAttribute } from "@tetralattice/rules";

interface PieceIconProps {
  piece: number;
  size?: string;
}

export function PieceIcon({ piece, size = "2.5rem" }: PieceIconProps) {
  const dark = pieceAttribute(piece, "color");
  const big = pieceAttribute(piece, "size");
  const square = pieceAttribute(piece, "shape");
  const hollow = !pieceAttribute(piece, "fill");

  const fill = dark ? "var(--piece-dark)" : "var(--piece-light)";
  const outline = dark ? "var(--piece-dark-outline)" : "var(--piece-light-outline)";
  const hole = dark ? "var(--piece-dark-hole)" : "var(--piece-light-hole)";
  const shadow = "var(--piece-shadow)";
  const strokeWidth = big ? 5 : 3;

  const shapeSize = big ? 90 : 46;
  const shapeStart = (100 - shapeSize) / 2;
  const radius = big ? 45 : 23;
  const holeRadius = big ? 18 : 9;
  const holeSide = holeRadius * 2;

  const shadowY = square ? shapeStart + shapeSize - 1 : 50 + radius - 1;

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
            <rect
              x={50 - holeRadius}
              y={50 - holeRadius}
              width={holeSide}
              height={holeSide}
              rx={holeRadius * 0.2}
              fill={hole}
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
              fill={hole}
              stroke={outline}
              strokeWidth={big ? 4 : 3}
            />
          )}
        </>
      )}
    </svg>
  );
}
