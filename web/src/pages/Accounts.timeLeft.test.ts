import { describe, expect, it } from "vitest";
import { timeLeft } from "./Accounts";

describe("timeLeft", () => {
  const now = Date.parse("2026-12-16T13:00:00Z");
  const at = (ms: number) => new Date(now + ms).toISOString();
  it("never says 0 days for a token with hours left", () => {
    expect(timeLeft(at(111 * 60_000), now)).toBe("in 1 hour");
    expect(timeLeft(at(5 * 3_600_000), now)).toBe("in 5 hours");
    expect(timeLeft(at(25 * 60_000), now)).toBe("in 25 minutes");
    expect(timeLeft(at(3 * 86_400_000), now)).toBe("in 3 days");
    expect(timeLeft(at(-1000), now)).toBeNull();
    expect(timeLeft(null, now)).toBeNull();
  });
});
