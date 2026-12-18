import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "../../components/toast";
import type { EditRun } from "../../api/types";
import { AiEditBox, EditRunPill } from "./InfoPanels";

const wrap = (ui: React.ReactElement) => (
  <QueryClientProvider client={new QueryClient()}>
    <ToastProvider>{ui}</ToastProvider>
  </QueryClientProvider>
);

const started = new Date(Date.now() - 42_000).toISOString();

describe("writer edit progress", () => {
  it("shows the edit as in progress, with what was asked and for how long, and holds the button", () => {
    const run: EditRun = { working: true, target: "linkedin", instruction: "Stronger first line", via: "web", startedAt: started };
    render(wrap(<AiEditBox postId={1} platforms={["linkedin"]} run={run} onDone={vi.fn()} />));
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Rewriting the LinkedIn post");
    expect(status).toHaveTextContent("Stronger first line");
    expect(status).toHaveTextContent(/4[2-9]s/);
    expect(screen.getByRole("button", { name: /Writer is on it/ })).toBeDisabled();
  });

  it("says when an edit from Telegram is running, and the pill shows at the top", () => {
    const run: EditRun = { working: true, target: "all", instruction: "Shorter", via: "telegram", startedAt: started };
    render(wrap(<EditRunPill run={run} />));
    expect(screen.getByRole("status")).toHaveTextContent("Rewriting everything");
    render(wrap(<AiEditBox postId={1} platforms={[]} run={run} onDone={vi.fn()} />));
    expect(screen.getByText(/from Telegram/)).toBeInTheDocument();
  });

  it("says how it ended", () => {
    const failed: EditRun = { working: false, target: "article", instruction: "x", via: "web", startedAt: started, finishedAt: started, error: "The writer timed out." };
    const { unmount } = render(wrap(<AiEditBox postId={1} platforms={[]} run={failed} onDone={vi.fn()} />));
    expect(screen.getByText(/didn't go through/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Ask the writer/ })).toBeInTheDocument();
    unmount();
    const done: EditRun = { ...failed, error: undefined, instruction: "Less formal" };
    render(wrap(<AiEditBox postId={1} platforms={[]} run={done} onDone={vi.fn()} />));
    expect(screen.getByRole("status")).toHaveTextContent('Rewrote the article: "Less formal"');
  });
});
