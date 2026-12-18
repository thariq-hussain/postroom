import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A grid with no column template of its own (only `md:grid-cols-2` and the like) gets one implicit
 * `auto` column on small screens. That column grows to fit the widest unbreakable content inside it,
 * such as a one-line truncated title, so the page becomes wider than the phone and is clipped on the
 * right (the Today page on the Fold cover screen). `grid-cols-1` is `minmax(0, 1fr)` and stays inside.
 */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
}

describe("grid columns", () => {
  it("every grid sets a base column template", () => {
    const bad: string[] = [];
    for (const f of files(join(__dirname, ".."))) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/"([^"\n]*)"/g)) {
        const toks = m[1]!.split(/\s+/);
        if (!toks.includes("grid")) continue;
        if (toks.some((t) => /^grid-(cols|rows|flow)/.test(t))) continue;
        bad.push(`${f}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
