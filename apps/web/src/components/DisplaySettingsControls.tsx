import { useEffect, useRef, useState } from "react";
import type { DisplaySettings, Theme } from "../types";

const MIN_SCALE = 0.25;
const MAX_SCALE = 3;
const SCALE_STEP = 0.05;
const DEFAULT_SCALE = 1;

/** Position of the 100% mark along the slider track, ignoring thumb insets. */
const ANCHOR_FRACTION = (DEFAULT_SCALE - MIN_SCALE) / (MAX_SCALE - MIN_SCALE);

function toPercent(scale: number): number {
  return Math.round(scale * 100);
}

function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** Snap an arbitrary scale to the slider's step grid so the two controls agree. */
function snapScale(scale: number): number {
  const steps = Math.round((scale - MIN_SCALE) / SCALE_STEP);
  return Number((MIN_SCALE + steps * SCALE_STEP).toFixed(2));
}

interface DisplaySettingsControlsProps {
  settings: DisplaySettings;
  onChange: (updater: (current: DisplaySettings) => DisplaySettings) => void;
}

export function DisplaySettingsControls({ settings, onChange }: DisplaySettingsControlsProps) {
  const percent = toPercent(settings.uiScale);
  const [scaleText, setScaleText] = useState(String(percent));
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    setScaleText(String(toPercent(settings.uiScale)));
  }, [settings.uiScale]);

  function applyScale(next: number) {
    onChange((current) => ({ ...current, uiScale: next }));
  }

  function openScaleDialog() {
    setScaleText(String(toPercent(settings.uiScale)));
    dialogRef.current?.showModal();
  }

  function commitTypedScale() {
    const parsed = Number(scaleText);
    if (!scaleText.trim() || !Number.isFinite(parsed)) {
      setScaleText(String(toPercent(settings.uiScale)));
      return;
    }

    const next = snapScale(clampScale(parsed / 100));
    setScaleText(String(toPercent(next)));

    if (next !== settings.uiScale) {
      applyScale(next);
    }
  }

  return (
    <>
      <div className="setting-row">
        <span>Interface scale: {percent}%</span>
        <button
          type="button"
          className="secondary"
          aria-haspopup="dialog"
          onClick={openScaleDialog}
        >
          Adjust scale
        </button>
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
          <option value="sanctuary">Sanctuary</option>
          <option value="dark">Dark</option>
          <option value="light">Light</option>
          <option value="contrast-dark">High-contrast Dark</option>
          <option value="contrast-light">High-contrast Light</option>
        </select>
      </div>

      <div className="setting-row">
        <label>
          <input
            id="view-mode"
            type="checkbox"
            checked={settings.viewMode === "3d"}
            onChange={(event) =>
              onChange((current) => ({
                ...current,
                viewMode: event.target.checked ? "3d" : "top-down",
              }))
            }
          />
          3D view
        </label>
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

      <dialog
        ref={dialogRef}
        className="scale-dialog"
        aria-labelledby="scale-dialog-title"
        onClose={() => setScaleText(String(toPercent(settings.uiScale)))}
        onClick={(event) => {
          if (event.target === dialogRef.current) {
            dialogRef.current.close();
          }
        }}
      >
        <h2 id="scale-dialog-title">Interface Scale</h2>
        <p id="scale-dialog-hint">
          Drag the slider or type a percentage from 25 to 300. The page scales as you adjust it;
          this window is fixed in place so the control stays put.
        </p>
        <div className="scale-dialog-value">
          <label htmlFor="ui-scale">Interface scale: {percent}%</label>
          <div className="scale-input">
            <input
              id="ui-scale-value"
              type="number"
              min={toPercent(MIN_SCALE)}
              max={toPercent(MAX_SCALE)}
              step={toPercent(SCALE_STEP)}
              inputMode="numeric"
              aria-label="Interface scale percent"
              aria-describedby="scale-dialog-hint"
              value={scaleText}
              onChange={(event) => setScaleText(event.target.value)}
              onBlur={commitTypedScale}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitTypedScale();
                }
              }}
            />
            <span aria-hidden="true">%</span>
          </div>
        </div>
        <div className="scale-slider">
          <input
            id="ui-scale"
            type="range"
            min={MIN_SCALE}
            max={MAX_SCALE}
            step={SCALE_STEP}
            value={settings.uiScale}
            aria-valuetext={`${percent} percent`}
            aria-describedby="scale-dialog-hint"
            onChange={(event) => applyScale(Number(event.target.value))}
          />
          <span
            className="scale-anchor"
            aria-hidden="true"
            style={{
              // 8px accounts for half the native thumb width at each end.
              left: `calc(8px + (100% - 16px) * ${ANCHOR_FRACTION})`,
            }}
          >
            <span className="scale-anchor-tick" />
            <span className="scale-anchor-label">100%</span>
          </span>
        </div>
        <div className="scale-dialog-actions">
          <button type="button" onClick={() => dialogRef.current?.close()}>
            Done
          </button>
        </div>
      </dialog>
    </>
  );
}
