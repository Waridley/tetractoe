import type { ViewMode } from "./types";

export type ScrollDirection = "up" | "down" | "left" | "right";

export const SCROLL_ARROWS: Record<ScrollDirection, string> = {
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
};

export function scrollHintText(direction: ScrollDirection, viewMode: ViewMode): string {
  if (viewMode === "3d" && (direction === "left" || direction === "right")) {
    return "Use 2 fingers to pan or 1 finger to rotate";
  }
  return `Scroll ${direction} to see the next action`;
}
