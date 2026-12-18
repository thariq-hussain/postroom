import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SwipeRow } from "./SwipeRow";

describe("SwipeRow", () => {
  it("offers its actions behind the menu button for keyboard and mouse users", () => {
    const approve = vi.fn();
    const skip = vi.fn();
    render(
      <SwipeRow menuLabel="Actions for row" right={{ label: "Approve", tone: "accent", onCommit: approve }} left={{ label: "Skip", tone: "danger", onCommit: skip }}>
        <span>Row content</span>
      </SwipeRow>,
    );
    expect(screen.getByText("Row content")).toBeInTheDocument();
    const menu = screen.getByRole("button", { name: "Actions for row" });
    expect(menu).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(menu);
    expect(menu).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(approve).toHaveBeenCalledTimes(1);
    expect(skip).not.toHaveBeenCalled();
  });

  it("renders no menu when there are no actions", () => {
    render(
      <SwipeRow>
        <span>Plain</span>
      </SwipeRow>,
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
