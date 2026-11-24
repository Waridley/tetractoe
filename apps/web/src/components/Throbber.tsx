interface ThrobberProps {
  label: string;
}

export function Throbber({ label }: ThrobberProps) {
  return (
    <span className="refresh-status" role="status" aria-live="polite">
      <span className="throbber" aria-hidden="true" />
      {label}
    </span>
  );
}
