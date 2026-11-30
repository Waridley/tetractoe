import type { DisplaySettings, Theme } from "../types";

interface DisplaySettingsControlsProps {
  settings: DisplaySettings;
  onChange: (updater: (current: DisplaySettings) => DisplaySettings) => void;
}

export function DisplaySettingsControls({ settings, onChange }: DisplaySettingsControlsProps) {
  return (
    <>
      <div className="setting-row">
        <label htmlFor="ui-scale">Interface scale: {Math.round(settings.uiScale * 100)}%</label>
        <input
          id="ui-scale"
          type="range"
          min="0.25"
          max="3"
          step="0.25"
          value={settings.uiScale}
          aria-valuetext={`${Math.round(settings.uiScale * 100)} percent`}
          onChange={(event) =>
            onChange((current) => ({ ...current, uiScale: Number(event.target.value) }))
          }
        />
      </div>

      <div className="setting-row">
        <label htmlFor="theme">Theme</label>
        <select
          id="theme"
          value={settings.theme}
          onChange={(event) =>
            onChange((current) => ({ ...current, theme: event.target.value as Theme }))
          }
        >
          <option value="light">Light</option>
          <option value="dark">Dark</option>
          <option value="contrast">High contrast</option>
        </select>
      </div>

      <div className="setting-row">
        <label htmlFor="view-mode">Board view</label>
        <select
          id="view-mode"
          value={settings.viewMode}
          onChange={(event) =>
            onChange((current) => ({
              ...current,
              viewMode: event.target.value === "3d" ? "3d" : "top-down",
            }))
          }
        >
          <option value="top-down">Top-down</option>
          <option value="3d">3D view</option>
        </select>
      </div>

      <div className="setting-row">
        <label>
          <input
            type="checkbox"
            checked={settings.showLabels}
            onChange={(event) =>
              onChange((current) => ({ ...current, showLabels: event.target.checked }))
            }
          />
          Show piece attribute text on the board
        </label>
      </div>
    </>
  );
}
