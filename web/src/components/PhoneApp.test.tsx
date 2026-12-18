import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "./toast";
import { NotificationsSection } from "./PhoneApp";
import { pushCapable, swCapable, unavailableReason } from "../lib/pwa";
import { windowClass } from "../lib/layout";

describe("window classes", () => {
  it("maps the Fold cover screen, inner screen and desktop", () => {
    expect(windowClass(360)).toBe("compact");
    expect(windowClass(412)).toBe("compact");
    expect(windowClass(673)).toBe("medium");
    expect(windowClass(904)).toBe("medium");
    expect(windowClass(1280)).toBe("expanded");
  });
});

describe("Phone app settings without service workers", () => {
  it("feature-detects and explains instead of offering install or push", () => {
    // jsdom has no service worker, no push and this is not a production build.
    expect(swCapable()).toBe(false);
    expect(pushCapable()).toBe(false);
    expect(unavailableReason()).toBeTruthy();
  });

  it("renders quiet hours and hides the switches it cannot use", () => {
    const onChange = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <NotificationsSection value={{ quietHours: { enabled: true, start: "22:00", end: "07:00" }, urgentDuringQuiet: true, strongStories: { enabled: true, maxPerDay: 4 } }} onChange={onChange} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByText(unavailableReason()!)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /send test/i })).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("22:00")).toBeInTheDocument();
    expect(screen.getByDisplayValue("07:00")).toBeInTheDocument();
  });
});
