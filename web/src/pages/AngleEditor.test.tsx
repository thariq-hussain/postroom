import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "../components/toast";
import { api } from "../api/client";
import { AngleEditor } from "./Today";

const wrap = (ui: React.ReactElement) => (
  <QueryClientProvider client={new QueryClient()}>
    <ToastProvider>{ui}</ToastProvider>
  </QueryClientProvider>
);

afterEach(() => vi.restoreAllMocks());

describe("editing your angle on a story", () => {
  it("lets you change the angle and saves it", async () => {
    const spy = vi
      .spyOn(api, "editStoryAngle")
      .mockResolvedValue({ angle: "My own take", draftIds: [] });
    render(wrap(<AngleEditor storyId={7} angle="The old take" />));
    expect(screen.getByText("The old take")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    const box = screen.getByLabelText("Your angle");
    expect(box).toHaveValue("The old take");
    expect(screen.getByRole("button", { name: "Save angle" })).toBeDisabled();
    fireEvent.change(box, { target: { value: "My own take" } });
    fireEvent.click(screen.getByRole("button", { name: "Save angle" }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith(7, "My own take"));
    expect(await screen.findByText(/Angle saved/)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByLabelText("Your angle")).not.toBeInTheDocument(),
    );
  });

  it("offers to add one when there isn't any, and Cancel changes nothing", () => {
    const spy = vi.spyOn(api, "editStoryAngle");
    render(wrap(<AngleEditor storyId={7} angle={null} />));
    expect(screen.getByText("No angle yet.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Add your angle/ }));
    fireEvent.change(screen.getByLabelText("Your angle"), {
      target: { value: "Something" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Your angle")).not.toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });
});
