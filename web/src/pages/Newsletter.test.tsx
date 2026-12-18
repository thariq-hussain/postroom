import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { ToastProvider } from "../components/toast";
import { mockRequest, resetMock } from "../api/mock";
import type { NewsletterDetail, NlSubscriberPage } from "../api/types";
import { NewsletterPage } from "./Newsletter";

beforeAll(() => {
  sessionStorage.setItem("postroom-demo", "1");
  if (!window.matchMedia) {
    Object.defineProperty(window, "matchMedia", {
      value: (q: string) => ({ matches: false, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }),
    });
  }
});
beforeEach(() => resetMock());

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/newsletter" element={<NewsletterPage />} />
            <Route path="/newsletter/:id" element={<NewsletterPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe("demo API for the newsletter", () => {
  it("keeps per-issue lists and time, and an edit voids the approval", async () => {
    await mockRequest("POST", "/newsletters/12/approve");
    await mockRequest("PATCH", "/newsletters/12", { listIds: [3, 4], sendAt: "2030-01-01T05:00:00.000Z" });
    const n = await mockRequest<NewsletterDetail>("GET", "/newsletters/12");
    expect(n.listIds).toEqual([3, 4]);
    expect(n.sendAt).toBe("2030-01-01T05:00:00.000Z");
    expect(n.status).toBe("draft");
    expect(n.issueNo).toBe(12);
  });

  it("only cancels an approved issue, and a test needs a test address", async () => {
    await expect(mockRequest("POST", "/newsletters/12/cancel")).rejects.toThrow(/approved/);
    await mockRequest("POST", "/newsletters/12/approve");
    await expect(mockRequest("POST", "/newsletters/12/cancel")).resolves.toEqual({ ok: true });
    await expect(mockRequest("POST", "/newsletters/12/test")).rejects.toThrow(/test address/);
  });

  it("filters subscribers by list, status and search", async () => {
    const blocked = await mockRequest<NlSubscriberPage>("GET", "/listmonk/subscribers?status=blocklisted");
    expect(blocked.results.every((s) => s.status === "blocklisted")).toBe(true);
    const lab = await mockRequest<NlSubscriberPage>("GET", "/listmonk/subscribers?listId=4");
    expect(lab.results.every((s) => s.lists.some((l) => l.id === 4))).toBe(true);
    const one = await mockRequest<NlSubscriberPage>("GET", "/listmonk/subscribers?q=me%40example.com");
    expect(one.total).toBe(1);
  });
});

describe("Newsletter page", () => {
  it("asks for a test address once, then sends the test only there", async () => {
    renderAt("/newsletter/12");
    fireEvent.click(await screen.findByRole("button", { name: /send a test to me/i }));
    const field = await screen.findByLabelText(/your address for tests/i);
    fireEvent.change(field, { target: { value: "me@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: /save and send/i }));
    await screen.findByText(/test sent at/i);
  });

  it("shows the default lists as picked and the reach", async () => {
    renderAt("/newsletter/12");
    const digest = await screen.findByRole("button", { name: /the weekly digest/i, pressed: true });
    expect(digest).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /build notes/i, pressed: false })).toBeInTheDocument();
    expect(screen.getByText(/confirmed people/i)).toBeInTheDocument();
  });

  it("lists, subscribers and a block that asks first", async () => {
    renderAt("/newsletter?tab=audience");
    await screen.findByRole("button", { name: /edit build notes/i });
    const search = screen.getByLabelText(/search by name or email/i);
    fireEvent.change(search, { target: { value: "me@example.com" } });
    const row = await screen.findByRole("button", { name: /alex/i });
    fireEvent.click(row);
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("button", { name: /^block$/i }));
    expect(await within(sheet).findByText(/block this address/i)).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: /don't block/i }));
    await waitFor(() => expect(within(sheet).queryByText(/block this address/i)).not.toBeInTheDocument());
  });

  it("shows a sent issue's funnel and the Apple Mail note", async () => {
    renderAt("/newsletter?tab=analytics");
    expect(await screen.findByText(/opened it/i)).toBeInTheDocument();
    expect(screen.getAllByText("Clicked").length).toBeGreaterThan(0);
    expect(screen.getByText(/apple mail opens emails on its own/i)).toBeInTheDocument();
    expect(await screen.findByText(/most clicked links/i)).toBeInTheDocument();
  });
});
