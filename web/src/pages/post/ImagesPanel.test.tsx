import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "../../components/toast";
import { api } from "../../api/client";
import type { ImagesRun } from "../../api/types";
import { ImagesPanel, artErrorText, elapsedText } from "./ImagesPanel";

const wrap = (ui: React.ReactElement) => (
  <QueryClientProvider client={new QueryClient()}>
    <ToastProvider>{ui}</ToastProvider>
  </QueryClientProvider>
);

const started = new Date(Date.now() - 45_000).toISOString();

describe("ImagesPanel progress", () => {
  it("keeps showing that art is being made while the server works, also after a reload", () => {
    const run: ImagesRun = { working: true, startedAt: started };
    render(wrap(<ImagesPanel postId={1} assets={[]} run={run} onChanged={vi.fn()} />));
    expect(screen.getByRole("button", { name: /Developing/ })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Making new background art");
    expect(screen.getByRole("status")).toHaveTextContent(/4[5-9]s/);
  });

  it("stays on after the request returns, until the run it started finishes, then says how it went", async () => {
    const runStart = new Date().toISOString();
    vi.spyOn(api, "regenerateImages").mockResolvedValue({ ok: true, run: { working: true, startedAt: runStart } });
    const onChanged = vi.fn();
    const { rerender } = render(wrap(<ImagesPanel postId={1} assets={[]} run={null} onChanged={onChanged} />));
    fireEvent.click(screen.getByRole("button", { name: /Regenerate|Make art/ }));
    await act(async () => undefined);
    expect(screen.getByRole("button", { name: /Developing/ })).toBeDisabled();

    // The page refetches and sees the run working: still developing, long after the 2 second minimum.
    rerender(wrap(<ImagesPanel postId={1} assets={[]} run={{ working: true, startedAt: runStart }} onChanged={onChanged} />));
    expect(screen.getByRole("button", { name: /Developing/ })).toBeDisabled();

    // It ends with no new art: the button comes back and the reason shows.
    rerender(wrap(<ImagesPanel postId={1} assets={[]} run={{ working: false, startedAt: runStart, finishedAt: new Date().toISOString(), made: 0, error: "background_wide: gemini 429: Quota exceeded" }} onChanged={onChanged} />));
    expect(await screen.findByText(/No new art this time. The art model is out of quota right now./)).toBeInTheDocument();
    expect(screen.getByText(/The last remake made no new art/)).toBeInTheDocument();
  });

  it("formats time and errors plainly", () => {
    expect(elapsedText(45_000)).toBe("45s");
    expect(elapsedText(125_000)).toBe("2m 05s");
    expect(artErrorText("background_tall: openai 400: billing hard limit, insufficient funds")).toBe("The art model account is out of credit.");
  });
});
