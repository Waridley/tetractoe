import type { ViewMode } from "../types";

interface BoardViewToggleProps {
  viewMode: ViewMode;
  onChange: (viewMode: ViewMode) => void;
}

export function BoardViewToggle({ viewMode, onChange }: BoardViewToggleProps) {
  return (
    <div className="board-view-toggle">
      <label>
        <input
          id="view-mode"
          type="checkbox"
          checked={viewMode === "3d"}
          onChange={(event) => onChange(event.target.checked ? "3d" : "top-down")}
        />
        3D view
      </label>
    </div>
  );
}
