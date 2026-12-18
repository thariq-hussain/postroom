import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 30000,
    // Tests run in a fixed non-UTC zone with no daylight saving, so offset bugs show up and results match on every machine.
    env: { TZ: "Etc/GMT-4" },
  },
});
