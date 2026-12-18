import { describe, expect, it } from "vitest";
import { ART_DIRECTIONS, conceptFromPrompt, directionFromPrompt, layoutFor, pickDirection } from "./directions.js";
import { composeImagePrompt } from "./prompt.js";

describe("art directions", () => {
  it("never picks a look used in the last few arts", () => {
    const recent = ART_DIRECTIONS.slice(0, 6).map((d) => d.id);
    for (let i = 0; i < 50; i++) expect(recent).not.toContain(pickDirection(recent).id);
  });

  it("still picks one when every look was used recently", () => {
    const all = ART_DIRECTIONS.map((d) => d.id);
    expect(all).toContain(pickDirection(all, () => 0).id);
  });

  it("reads the look and the concept back from a stored prompt", () => {
    const p = composeImagePrompt("A kettle on a camp stove at dawn, steam curling.", "Risograph print", ["text"], "wide", { direction: "risograph", layout: "float" });
    expect(directionFromPrompt(p)).toBe("risograph");
    expect(conceptFromPrompt(p)).toBe("A kettle on a camp stove at dawn, steam curling.");
    expect(p).toContain("small headline card");
    expect(directionFromPrompt("Old prompt\n\nStyle: Minimal dark.")).toBeNull();
  });

  it("asks for the subject where each layout leaves room", () => {
    expect(composeImagePrompt("c c c c c c c c c c", "s", [], "wide", { layout: "panel" })).toContain("right half, centred");
    expect(composeImagePrompt("c c c c c c c c c c", "s", [], "tall", { layout: "classic" })).toContain("lower half calm and dark");
  });

  it("matches the card layout to the look, and keeps older art steady", () => {
    expect(layoutFor("paper-collage", 1)).toBe("panel");
    expect(layoutFor("house", 5)).toBe("classic");
    expect(layoutFor(null, 7)).toBe("classic");
    expect(layoutFor("custom", 4)).toBe(layoutFor("custom", 4));
  });
});
