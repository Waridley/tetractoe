import { describe, expect, it } from "vitest";
import { scrollHintText } from "./tutorialHints";

describe("tutorial scroll hints", () => {
  it("uses touch pan/rotate wording for horizontal hints while placing in 3D", () => {
    expect(
      scrollHintText("left", "3d", { placing: true, finePointer: false }),
    ).toBe("Use 2 fingers to pan or 1 finger to rotate");
    expect(
      scrollHintText("right", "3d", { placing: true, finePointer: false }),
    ).toBe("Use 2 fingers to pan or 1 finger to rotate");
  });

  it("uses mouse click-drag wording for horizontal hints while placing in 3D", () => {
    expect(
      scrollHintText("left", "3d", { placing: true, finePointer: true }),
    ).toBe("Right-click drag to pan or left-click drag to rotate");
    expect(
      scrollHintText("right", "3d", { placing: true, finePointer: true }),
    ).toBe("Right-click drag to pan or left-click drag to rotate");
  });

  it("keeps scroll wording outside board placement", () => {
    expect(
      scrollHintText("left", "3d", { placing: false, finePointer: false }),
    ).toBe("Scroll left to see the next action");
    expect(
      scrollHintText("left", "3d", { placing: false, finePointer: true }),
    ).toBe("Scroll left to see the next action");
    expect(
      scrollHintText("right", "top-down", { placing: true, finePointer: true }),
    ).toBe("Scroll right to see the next action");
  });

  it("keeps scroll wording for vertical 3D hints", () => {
    expect(scrollHintText("up", "3d", { placing: true, finePointer: true })).toBe(
      "Scroll up to see the next action",
    );
    expect(scrollHintText("down", "3d", { placing: true, finePointer: false })).toBe(
      "Scroll down to see the next action",
    );
  });
});
