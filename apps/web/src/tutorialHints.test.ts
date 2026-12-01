import { describe, expect, it } from "vitest";
import { scrollHintText } from "./tutorialHints";

describe("tutorial scroll hints", () => {
  it("uses pan/rotate wording for horizontal hints in 3D", () => {
    expect(scrollHintText("left", "3d")).toBe(
      "Use 2 fingers to pan or 1 finger to rotate",
    );
    expect(scrollHintText("right", "3d")).toBe(
      "Use 2 fingers to pan or 1 finger to rotate",
    );
  });

  it("keeps scroll wording for vertical 3D hints and top-down hints", () => {
    expect(scrollHintText("up", "3d")).toBe("Scroll up to see the next action");
    expect(scrollHintText("down", "3d")).toBe("Scroll down to see the next action");
    expect(scrollHintText("left", "top-down")).toBe("Scroll left to see the next action");
    expect(scrollHintText("right", "top-down")).toBe("Scroll right to see the next action");
  });
});
