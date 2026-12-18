import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { SlideToApprove, fillWidthAt, labelPadding } from "./SlideToApprove";

// Thumb 52 px, 4 px padding: the track is 60 px tall.
describe("SlideToApprove highlighter", () => {
  it("at rest is a circle centred on the thumb, the same 4 px all round", () => {
    // Was 56 px wide from the track's left edge: 4 px of yellow on the left, none on the right.
    expect(fillWidthAt(0)).toBe(60);
  });
  it("fills the whole track when the thumb reaches the end", () => {
    const width = 360;
    const max = width - 52 - 4 * 2;
    expect(fillWidthAt(max)).toBe(width);
  });
  it("gives the thumb a tight shadow and a focus ring the track can't clip", () => {
    const { getByRole } = render(<SlideToApprove label="Approve and publish" onConfirm={() => undefined} />);
    const thumb = getByRole("button", { name: "Approve and publish" });
    expect(thumb.className).not.toMatch(/shadow-card|outline-offset-4/);
    expect(thumb.className).toMatch(/focus-visible:outline-offset-0/);
  });
});

describe("SlideToApprove label", () => {
  it("centres the text in the blue space beside the knob, the same gap on both sides", () => {
    // Knob plus ring is 60 px; was pl-14 (56 px) and pr-6 (24 px), which put the text left of the free space's centre.
    const { paddingLeft, paddingRight } = labelPadding("start");
    expect(paddingLeft - 60).toBe(paddingRight);
  });
  it("centres Approving and Approved the same way when the knob is at the end", () => {
    const { paddingLeft, paddingRight } = labelPadding("end");
    expect(paddingRight - 60).toBe(paddingLeft);
  });
  it("puts the padding on the label row", () => {
    const { getByText } = render(<SlideToApprove label="Approve and publish" onConfirm={() => undefined} />);
    const row = getByText("Approve and publish").parentElement as HTMLElement;
    expect(row.style.paddingLeft).toBe("72px");
    expect(row.style.paddingRight).toBe("12px");
  });
});
