import { pieceAttribute } from "@tetralattice/rules";

interface PieceIconProps {
  piece: number;
  size?: string;
  extruded?: boolean;
}

export function PieceIcon({ piece, size = "2.5rem", extruded = false }: PieceIconProps) {
  const dark = pieceAttribute(piece, "color");
  const big = pieceAttribute(piece, "size");
  const square = pieceAttribute(piece, "shape");
  const hollow = !pieceAttribute(piece, "fill");

  const fill = dark ? "var(--piece-dark)" : "var(--piece-light)";
  const outline = dark ? "var(--piece-dark-outline)" : "var(--piece-light-outline)";
  const hole = dark ? "var(--piece-dark-hole)" : "var(--piece-light-hole)";
  const body = dark ? "var(--piece-dark-body)" : "var(--piece-light-body)";
  const shadow = "var(--piece-shadow)";
  const strokeWidth = big ? 5 : 3;

  const shapeSize = big ? 90 : 46;
  const shapeStart = (100 - shapeSize) / 2;
  const radius = big ? 45 : 23;
  const holeRadius = big ? 18 : 9;
  const holeSide = holeRadius * 2;

  // In isometric mode the top face is lifted and a body is drawn down to the
  // board surface, giving the piece an extruded look without real 3D rendering.
  // The horizontal shift compensates for the board's rotateZ so the body reads
  // as a vertical extrusion rather than a piece lying flat on the board.
  const lift = extruded ? (big ? 200 : 100) : 0;
  const topX = 50 + lift * 0.364;
  const topStart = shapeStart - lift;
  const topCy = 50 - lift;

  const shadowY = square ? shapeStart + shapeSize - 1 : 50 + radius - 1;

  return (
    <svg
      className="piece-icon"
      viewBox="0 0 100 100"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      overflow={extruded ? "visible" : undefined}
    >
      <ellipse cx="50" cy={shadowY} rx="24" ry="6" fill={shadow} opacity="0.7" />
      {extruded ? (
        square ? (
          <>
            <path
              d={`M ${topX - shapeSize / 2} ${topStart} L ${topX + shapeSize / 2} ${topStart} L ${topX + shapeSize / 2} ${topStart + shapeSize} L ${shapeStart + shapeSize} ${shapeStart + shapeSize} L ${shapeStart} ${shapeStart + shapeSize} L ${shapeStart} ${shapeStart} Z`}
              fill={body}
              stroke={outline}
              strokeWidth={strokeWidth}
              strokeLinejoin="round"
            />
            <rect
              x={topX - shapeSize / 2}
              y={topStart}
              width={shapeSize}
              height={shapeSize}
              rx={shapeSize * 0.1}
              fill={fill}
              stroke={outline}
              strokeWidth={strokeWidth}
            />
            {hollow && (
              <rect
                x={topX - holeRadius}
                y={topCy - holeRadius}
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
              fill={body}
              stroke={outline}
              strokeWidth={strokeWidth}
            />
            <path
              d={`M ${50 - radius} 50 L ${topX - radius} ${topCy} L ${topX + radius} ${topCy} L ${50 + radius} 50 Z`}
              fill={body}
              stroke={outline}
              strokeWidth={strokeWidth}
              strokeLinejoin="round"
            />
            <circle
              cx={topX}
              cy={topCy}
              r={radius}
              fill={fill}
              stroke={outline}
              strokeWidth={strokeWidth}
            />
            {hollow && (
              <circle
                cx={topX}
                cy={topCy}
                r={holeRadius}
                fill={hole}
                stroke={outline}
                strokeWidth={big ? 4 : 3}
              />
            )}
          </>
        )
      ) : square ? (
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
