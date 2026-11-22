import { pieceAttribute } from "@tetralattice/rules";

export function PieceIcon({ piece, size = "2.5rem" }: { piece: number; size?: string }) {
  const dark = pieceAttribute(piece, "color");
  const tall = pieceAttribute(piece, "height");
  const square = pieceAttribute(piece, "shape");
  const hollow = !pieceAttribute(piece, "fill");

  const fill = dark ? "var(--piece-dark)" : "var(--piece-light)";
  const outline = dark ? "var(--piece-dark-outline)" : "var(--piece-light-outline)";
  const shadow = "var(--piece-shadow)";
  const strokeWidth = tall ? 6 : 3;

  return (
    <svg
      className="piece-icon"
      viewBox="0 0 100 100"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <ellipse
        cx="50"
        cy={tall ? 80 : 74}
        rx={tall ? 38 : 32}
        ry={tall ? 12 : 8}
        fill={shadow}
        opacity={tall ? 1 : 0.7}
      />
      {square ? (
        <>
          <rect
            x="18"
            y="14"
            width="64"
            height="64"
            rx="8"
            fill={fill}
            stroke={outline}
            strokeWidth={strokeWidth}
          />
          {hollow && (
            <circle cx="50" cy="46" r="11" fill="none" stroke={outline} strokeWidth="3" />
          )}
        </>
      ) : (
        <>
          <circle cx="50" cy="46" r="32" fill={fill} stroke={outline} strokeWidth={strokeWidth} />
          {hollow && <circle cx="50" cy="46" r="11" fill="none" stroke={outline} strokeWidth="3" />}
        </>
      )}
    </svg>
  );
}
