interface CardSkeletonProps {
  count?: number;
}

/** A card-shaped placeholder so a loading game list does not grow from a line. */
export function CardSkeleton({ count = 1 }: CardSkeletonProps) {
  return (
    <ul className="card-list skeleton-list" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <li key={index}>
          <div className="card skeleton-card">
            <span className="skeleton-line skeleton-line-title" />
            <span className="skeleton-line" />
            <span className="skeleton-line skeleton-line-short" />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Matches the real statistics grid while the values are being loaded. */
export function StatsSkeleton() {
  return (
    <dl className="stats-grid skeleton-grid" aria-hidden="true">
      {["Completed games", "Wins", "Losses", "Draws"].map((label) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            <span className="skeleton-line skeleton-line-value" />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Reserves the board footprint while the optional 3D renderer loads. */
export function BoardSkeleton({ label }: { label?: string }) {
  return (
    <div
      className="board board-skeleton"
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <span className="throbber" aria-hidden="true" />
    </div>
  );
}
