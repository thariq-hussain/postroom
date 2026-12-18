import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import { setAppTz } from "./lib/format";

// Tests read times in a fixed non-UTC zone with no daylight saving, whatever the machine's own zone is.
// A test that wants another zone calls setAppTz itself; this puts the fixed one back before the next test.
setAppTz("Etc/GMT-4");
beforeEach(() => {
  setAppTz("Etc/GMT-4");
});

afterEach(() => cleanup());
