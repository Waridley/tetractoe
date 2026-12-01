import type { ViewMode } from "./types";

export type ScrollDirection = "up" | "down" | "left" | "right";

export const SCROLL_ARROWS: Record<ScrollDirection, string> = {
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
};

interface ScrollHintOptions {
  placing: boolean;
  finePointer: boolean;
}

export function scrollHintText(
  direction: ScrollDirection,
  viewMode: ViewMode,
  { placing, finePointer }: ScrollHintOptions,
): string {
  if (viewMode === "3d" && placing && (direction === "left" || direction === "right")) {
    return finePointer
      ? "Right-click drag to pan or left-click drag to rotate"
      : "Use 2 fingers to pan or 1 finger to rotate";
  }
  return `Scroll ${direction} to see the next action`;
}
