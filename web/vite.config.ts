/// <reference types="vitest/config" />
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const demoBuild = process.env.VITE_DEMO === "1" || process.env.VITE_ROUTER === "memory";

/**
 * Emits /sw.js from sw/sw.js with the build id and the list of app files to keep offline.
 * Demo and preview builds get no service worker (they run in a sandboxed frame or as a static demo).
 */
function postroomServiceWorker(): Plugin {
  return {
    name: "postroom-service-worker",
    apply: "build",
    generateBundle(_options, bundle) {
      if (demoBuild) return;
      const template = readFileSync(fileURLToPath(new URL("./sw/sw.js", import.meta.url)), "utf8");
      const files = Object.keys(bundle)
        .filter((f) => f.startsWith("assets/") && /\.(js|css)$/.test(f))
        .sort()
        .map((f) => `/${f}`);
      const build = createHash("sha256").update(template).update(files.join("|")).digest("hex").slice(0, 12);
      const source = template.replace("__BUILD_ID__", build).replace("__PRECACHE__", JSON.stringify(files));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

export default defineConfig({
  base: process.env.VITE_ROUTER === "memory" ? "./" : "/",
  plugins: [react(), tailwindcss(), postroomServiceWorker()],
  server: {
    port: 5173,
    proxy: {
      "/api": { target: "http://localhost:8080", changeOrigin: false },
      "/media": { target: "http://localhost:8080", changeOrigin: false },
      "/.well-known": { target: "http://localhost:8080", changeOrigin: false },
    },
  },
  build: { outDir: "dist", sourcemap: false },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    setupFiles: ["./src/test-setup.ts"],
    css: false,
  },
});
