import { pieceAttribute } from "@tetralattice/rules";

interface PieceIconProps {
  piece: number;
  size?: string;
}

const SQRT3_OVER_2 = Math.sqrt(3) / 2;
const TRIANGLE_HOLE_SCALE = 0.46;

function formatPoints(vertices: Array<[number, number]>): string {
  return vertices.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
}

export function PieceIcon({ piece, size = "2.5rem" }: PieceIconProps) {
  const dark = pieceAttribute(piece, "color");
  const big = pieceAttribute(piece, "size");
  const triangle = pieceAttribute(piece, "shape");
  const hollow = !pieceAttribute(piece, "fill");

  const fill = dark ? "var(--piece-dark)" : "var(--piece-light)";
  const outline = dark ? "var(--piece-dark-outline)" : "var(--piece-light-outline)";
  const hole = dark ? "var(--piece-dark-hole)" : "var(--piece-light-hole)";
  const shadow = "var(--piece-shadow)";
  const strokeWidth = big ? 5 : 3;

  const shapeSize = big ? 90 : 46;
  const radius = big ? 45 : 23;
  const holeRadius = big ? 18 : 9;

  const triangleHeight = shapeSize * SQRT3_OVER_2;
  const triangleTopY = 50 - triangleHeight / 2;
  const triangleBottomY = 50 + triangleHeight / 2;
  const triangleCentroidY = triangleTopY + (triangleHeight * 2) / 3;

  const outerTriangle: Array<[number, number]> = [
    [50, triangleTopY],
    [50 + shapeSize / 2, triangleBottomY],
    [50 - shapeSize / 2, triangleBottomY],
  ];
  const innerTriangle: Array<[number, number]> = outerTriangle.map(([x, y]) => [
    50 + (x - 50) * TRIANGLE_HOLE_SCALE,
    triangleCentroidY + (y - triangleCentroidY) * TRIANGLE_HOLE_SCALE,
  ]);

  const shadowY = triangle ? triangleBottomY - 1 : 50 + radius - 1;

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
      {triangle ? (
        <>
          <polygon
            points={formatPoints(outerTriangle)}
            fill={fill}
            stroke={outline}
            strokeWidth={strokeWidth}
            strokeLinejoin="round"
          />
          {hollow && (
            <polygon
              points={formatPoints(innerTriangle)}
              fill={hole}
              stroke={outline}
              strokeWidth={big ? 4 : 3}
              strokeLinejoin="round"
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
